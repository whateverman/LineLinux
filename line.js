import { HistoryCache } from './cache.js'
import { reactions, canReact, summarize } from './ui/reactions.js'
import { SessionStorage, expired } from './session-store.js'
import { randomInt, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  inlineEmoji,
  stickerFrom,
  stickerMetadata,
  stickers,
  packs,
  lineEmojiMetadata,
} from './ui/expressions.js'
import { syncDirectory, profiles, photoURL, noticeBox, readMute } from './sync.js'
import { emailLogin, loginFailure, resumeLogin } from './login.js'
import { recordReads, refreshReads } from './receipts.js'

export const limit = 25 * 1024 * 1024
const types = {
  NONE: 'text',
  IMAGE: 'image',
  VIDEO: 'video',
  FILE: 'file',
  AUDIO: 'audio',
  STICKER: 'sticker',
  7: 'sticker',
  0: 'text',
  1: 'image',
  2: 'video',
  3: 'audio',
  14: 'file',
}
const kindOf = (file) =>
  ({
    'image/png': 'image',
    'image/jpeg': 'image',
    'image/webp': 'image',
    'image/gif': 'gif',
    'video/mp4': 'video',
  })[file.type] || 'file'

// History and message-box previews are scoped by LINE. Official accounts can
// omit the sender or use a service sender distinct from the conversation ID.
// Live events have no such scope and still need a routable peer.
function messageRoom(raw, self, scoped) {
  if (!raw?.id) return
  const mine = raw.from === self
  const peer = mine || raw.to?.startsWith('c') ? raw.to : raw.from
  if (!scoped) return peer
  if (peer === scoped) return scoped
  if (mine || scoped.startsWith('c') || raw.to?.startsWith('c')) return
  if (!raw.to || raw.to === self || raw.to === scoped) return scoped
}

// Display service notices as text. Never insert remote HTML or follow actions.
function noticeText(meta) {
  const fallback = [meta.ALT_TEXT, meta.NOTIFICATION, meta.NOTIFICATION_TEXT].find(
    (value) => typeof value === 'string' && value.trim(),
  )
  if (!meta.FLEX_JSON) return fallback
  try {
    const parts = []
    function visit(node, depth = 0) {
      if (!node || depth > 12 || parts.length >= 80) return
      if (node.type === 'text' && typeof node.text === 'string') parts.push(node.text)
      for (const section of [node.header, node.body, node.footer]) if (section) visit(section, depth + 1)
      if (Array.isArray(node.contents)) for (const child of node.contents) visit(child, depth + 1)
      else if (node.contents) visit(node.contents, depth + 1)
    }
    visit(JSON.parse(meta.FLEX_JSON))
    return parts.join('\n').trim() || fallback
  } catch {
    return fallback
  }
}

// LINE message IDs exceed Number.MAX_SAFE_INTEGER. Never coerce them to numbers.
function compareMessages(a, b) {
  if (a.time !== b.time) return a.time - b.time
  if (/^\d+$/.test(a.key) && /^\d+$/.test(b.key))
    return a.key.length - b.key.length || a.key.localeCompare(b.key)
  return 0
}

function latest(room) {
  let last
  for (const { item } of room.messages.values()) {
    if (!last || compareMessages(item, last) >= 0) last = item
  }
  return last
}

function preview(room) {
  const last = latest(room)
  if (!last?.unavailable) return last
  return (
    [...room.messages.values()]
      .map((e) => e.item)
      .filter((m) => !m.unavailable)
      .sort(compareMessages)
      .at(-1) || last
  )
}

// LINE may report a newer delivery than the history a linked device can see.
function deliveredKey(room, last = latest(room)) {
  const cursor = room.cursor?.messageId?.toString()
  if (!cursor || cursor === '0') return last?.key
  if (!last) return cursor
  if (/^\d+$/.test(last.key) && /^\d+$/.test(cursor))
    return BigInt(cursor) > BigInt(last.key) ? cursor : last.key
  return Number(room.cursor.deliveredTime) > last.time ? cursor : last.key
}

function phoneNotice(room) {
  return room.unread > 0 && room.id.startsWith('u') && !room.memo && !room.messages.size
}

function mergeReactions(entry, rows, start) {
  if (!Array.isArray(rows) || entry.reacting || entry.reacted > start) return false
  entry.reactions = rows
  return true
}

export class Session {
  constructor({
    login = emailLogin,
    tokenLogin = resumeLogin,
    cacheDir,
    vault,
    chats = false,
    notify,
    onUnread,
  } = {}) {
    this.vault = chats ? vault : undefined
    this.cacheDir = this.vault && cacheDir
    this.drafts = new Map()
    this.badges = new Map()
    this.triedHistory = new Set()
    this.historyFailures = 0
    this.tokenLogin = tokenLogin
    this.saving = Promise.resolve()
    this.login = login
    this.mode = chats ? 'chats' : 'private'
    this.rooms = new Map()
    this.names = new Map()
    this.photos = new Map()
    this.recentStickers = new Map()
    this.notify = notify
    this.onUnread = onUnread
    this.unreadTotal = 0
    this.alerts = true
    this.phase = 'idle'
    this.revision = 0
    this.controller = new AbortController()
  }
  async restore() {
    if (!this.vault || !['idle', 'paused'].includes(this.phase)) return
    this.phase = 'restoring'
    this.error = undefined
    let saved
    try {
      saved = await this.vault('load')
      if (this.controller.signal.aborted) return
      if (!saved) {
        this.phase = 'idle'
        return
      }
      if (!saved.mid || !saved.token || typeof saved.token !== 'string') throw Error()
      this.storage = new SessionStorage(saved)
      const client = await this.tokenLogin(
        { accessToken: saved.token },
        { device: 'IOSIPAD', storage: this.storage },
      )
      if (client.base.profile?.mid !== saved.mid) throw Error()
      this.client = client
      this.saved = true
      this.storage.cacheKey = saved.cacheKey
    } catch (err) {
      if (this.controller.signal.aborted) return
      if (saved && expired(err)) {
        try {
          await this.vault('clear')
          if (this.cacheDir) await new HistoryCache(this.cacheDir, saved.mid).clear().catch(() => {})
          this.phase = 'idle'
          this.error = 'Your LINE session expired. Sign in again.'
          return
        } catch {
          /* Keep the retry option when the keyring is locked. */
        }
      }
      this.phase = 'paused'
      this.error = saved
        ? 'Could not resume LINE. Check your connection and retry.'
        : 'Unlock your desktop keyring and retry.'
      return
    }
    await this.connected()
  }
  saveSession() {
    if (!this.vault || !this.client) return this.saving
    const base = this.client.base
    this.saving = this.saving.then(async () => {
      const previous = this.saveFailed
      try {
        await this.vault('save', this.storage.snapshot(base))
        this.saved = true
        this.saveFailed = false
      } catch {
        this.saveFailed = true
      }
      if (previous !== this.saveFailed) this.revision++
    })
    return this.saving
  }
  async start(email, password) {
    if (this.phase !== 'idle' || !email || !password) throw Error()
    this.error = undefined
    this.phase = 'login'
    this.storage = new SessionStorage()
    let stage = 'starting email login'
    try {
      this.client = await this.login(
        {
          email,
          password,
          pincode: String(randomInt(100000, 1000000)),
          onPincodeRequest: (pin) => {
            stage = 'waiting for phone verification'
            this.pin = pin
          },
        },
        // LINEJS documents IOSIPAD for password login. ANDROIDSECONDARY uses a
        // different session exchange after the PIN.
        { device: 'IOSIPAD', storage: this.storage },
        (step) => {
          stage = step
          this.pin = undefined
        },
      )
    } catch (err) {
      this.phase = 'idle'
      this.pin = undefined
      this.error = loginFailure(stage, err)
      return
    }
    await this.connected()
  }
  async connected() {
    if (this.controller.signal.aborted) return
    this.pin = this.error = undefined
    this.me = this.client.base.profile.mid
    if (this.cacheDir) {
      const oldKey = this.storage.cacheKey
      this.cache = new HistoryCache(this.cacheDir, this.me, oldKey)
      this.storage.cacheKey = this.cache.key.toString('base64')
      if (oldKey) {
        try {
          const cached = await this.cache.load()
          if (cached) {
            this.drafts = cached.drafts
            for (const { id, messages, readers, needsPage } of cached.rooms) {
              const room = this.room(id)
              room.messages = new Map(messages)
              room.readers = readers
              room.needsPage = needsPage
              room.time = latest(room)?.time || 0
              for (const entry of room.messages.values())
                entry.item.reactions = summarize(entry.reactions, this.me)
            }
          }
        } catch {
          this.cacheFailed = true
          this.cacheReadFailed = true
        }
      }
    }
    if (this.vault) {
      this.storage.mid = this.me
      // Token and refresh-token changes are emitted separately by LINEJS.
      this.storage.changed = () => {
        clearTimeout(this.saveTimer)
        this.saveTimer = setTimeout(() => this.saveSession(), 200)
        this.saveTimer.unref()
      }
      this.client.base.on?.('update:authtoken', this.storage.changed)
      await this.saveSession()
      if (this.controller.signal.aborted) return
    }
    this.started = Date.now()
    this.phase = 'ready'
    if (this.mode === 'private') this.marker = 'Memo ' + randomUUID().slice(0, 8)
    this.client.on('message', (msg) => this.accept(msg.raw, true))
    this.client.base.on?.('log', (e) => {
      if (e?.type?.startsWith('LegyPusherError') && !this.pushInterrupted) {
        this.pushInterrupted = true
        this.scheduleCheck(15000)
      }
    })
    if (!this.marker)
      this.client.on('event', (event) => {
        if (
          /^(?:NOTIFIED_)?(?:ADD_CONTACT|BLOCK_CONTACT|UNBLOCK_CONTACT|UPDATE_CONTACT|UPDATE_PROFILE|CREATE_CHAT|UPDATE_CHAT|DELETE_SELF_FROM_CHAT|ACCEPT_CHAT_INVITATION|JOIN_CHAT|LEAVE_CHAT|UPDATE_GROUP|CREATE_GROUP|LEAVE_GROUP|ACCEPT_GROUP_INVITATION|SEND_CHAT_REMOVED|SEND_CHAT_HIDDEN)$/.test(
            event.type,
          )
        )
          this.scheduleSync()
        if (event.type === 'NOTIFIED_TYPING' || event.type === 62) this.typingEvent(event)
        if (event.type === 'UPDATE_SERVICE_CHAT_NOTIFICATION_TEXT') this.scheduleSync()
        if (['SEND_REACTION', 'NOTIFIED_SEND_REACTION', 139, 140].includes(event.type)) {
          // The operation is only a hint. Use the server's per-message list
          // so another device can change or undo our reaction, too.
          const room = [event.param1, event.param2, this.foreground]
            .map((id) => this.rooms.get(id))
            .find((r) => r?.opened)
          if (room && !room.reactionTimer) {
            room.reactionTimer = setTimeout(() => {
              room.reactionTimer = undefined
              void this.refreshReactions(room)
            }, 450)
            room.reactionTimer.unref()
          }
        }
        if (event.type === 'NOTIFIED_READ_MESSAGE') {
          const room = this.rooms.get(event.param1)
          if (!room?.opened || room.memo || room.lineNotices || event.param2 === this.me) return
          // A direct receipt can identify an exact outbound message even
          // when a linked device cannot fetch historic read ranges.
          if (room.id.startsWith('u') && event.param2 === room.id && event.param3) {
            const item = room.messages.get(String(event.param3))?.item
            if (recordReads(room, item, 1)) this.changed()
          }
          // A group may produce several events at once. Request the actual
          // ranges rather than incrementing a counter for duplicate events.
          if (!room.receiptTimer) {
            room.receiptTimer = setTimeout(() => {
              room.receiptTimer = undefined
              void refreshReads(this, room)
            }, 400)
            room.receiptTimer.unref()
          }
        }
        if (event.type === 'SEND_CHAT_CHECKED' && this.rooms.has(event.param1)) {
          const room = this.rooms.get(event.param1)
          // The phone may be acknowledging an older message while a new one arrives.
          const key = deliveredKey(room)
          if (key && event.param2 && String(event.param2) !== key) return
          room.readKey = key
          room.unread = 0
          room.changed = ++this.revision
          this.publishUnread()
        }
      })
    this.client.listen({ talk: true, square: false, signal: this.controller.signal })
    if (!this.marker) await this.list()
    if (!this.checkTimer) this.scheduleCheck(60000)
  }
  // Transient presence belongs to the live room only, never history or unread counts.
  typingEvent(event) {
    if (this.phase !== 'ready' || this.mode !== 'chats') return
    const params = [event.param1, event.param2, event.param3].filter((v) => typeof v === 'string')
    const group = params.find((v) => v.startsWith('c'))
    const sender = params.find((v) => v.startsWith('u'))
    const room = this.rooms.get(group || sender)
    if (
      !room ||
      !sender ||
      sender === this.me ||
      room.memo ||
      room.lineNotices ||
      room.bot ||
      room.hidden
    )
      return
    const time = Number(event.createdTime)
    if (time > 0 && time < Date.now() - 7000) return
    const stop =
      event.isTyping === false || params.some((v) => ['0', 'false', 'STOP', 'PAUSED'].includes(v))
    if (stop) return this.stopTyping(room, sender)
    room.typing ??= new Map()
    clearTimeout(room.typing.get(sender))
    const timer = setTimeout(() => this.stopTyping(room, sender), 6000)
    timer.unref()
    if (!room.typing.has(sender)) this.revision++
    room.typing.set(sender, timer)
  }
  stopTyping(room, sender) {
    if (!room.typing?.has(sender)) return
    clearTimeout(room.typing.get(sender))
    room.typing.delete(sender)
    this.revision++
  }
  typingLabel(room) {
    if (!room.typing?.size) return
    if (!room.id.startsWith('c')) return 'Typing…'
    const names = [...room.typing.keys()].map((sender) => this.names.get(sender) || 'Someone')
    if (names.length === 1) return names[0] + ' is typing…'
    if (names.length === 2 && !names.includes('Someone')) return names.join(' and ') + ' are typing…'
    return names.length + ' people are typing…'
  }
  setDraft(id, text, reply) {
    if (typeof text !== 'string' || text.length > 5000 || !this.rooms.has(id)) throw Error()
    if (reply && !this.rooms.get(id)?.messages.has(reply)) reply = undefined
    if (text || reply) this.drafts.set(id, { text, reply })
    else this.drafts.delete(id)
    this.changed()
  }
  changed() {
    this.revision++
    if (!this.cache || this.cacheTimer || this.phase !== 'ready' || this.cacheReadFailed) return
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = undefined
      void this.persist()
    }, 650)
    this.cacheTimer.unref()
  }
  async persist() {
    if (!this.cache || this.cacheReadFailed || !this.saved) return
    const previous = this.cacheFailed
    try {
      await this.cache.save(this)
      this.cacheFailed = false
    } catch {
      this.cacheFailed = true
    }
    if (this.cacheFailed !== previous) this.revision++
  }
  async fillHistory() {
    if (this.historyPaused || this.filling || this.phase !== 'ready' || this.mode !== 'chats') return
    this.filling = true
    try {
      for (const room of [...this.rooms.values()].sort((a, b) => b.time - a.time)) {
        if (this.controller.signal.aborted || this.phase !== 'ready') break
        if (
          !room.chat ||
          room.opened ||
          room.hidden ||
          room.lineNotices ||
          room.bot ||
          this.excluded(room) ||
          this.triedHistory.has(room.id) ||
          (!room.time && !room.unread) ||
          (room.id.startsWith('u') && !room.memo && room.name === room.id)
        )
          continue
        const last = latest(room)
        if (!room.needsPage && last && !last.unavailable && deliveredKey(room, last) === last.key)
          continue
        this.triedHistory.add(room.id)
        try {
          await this.history(room.id, true)
          this.historyFailures = 0
        } catch (err) {
          if (
            ['EXCESSIVE_ACCESS', 'ABUSE_BLOCK'].includes(err?.data?.code) ||
            ++this.historyFailures >= 3
          ) {
            this.historyPaused = true
            break
          }
        }
        await delay(900, undefined, { signal: this.controller.signal })
      }
    } catch {
      /* shutdown */
    } finally {
      this.filling = false
    }
  }
  scheduleCheck(delay) {
    if (this.mode !== 'chats' || this.controller.signal.aborted) return
    clearTimeout(this.checkTimer)
    this.checkTimer = setTimeout(async () => {
      if (!this.syncing) await this.list(true)
      this.scheduleCheck(this.pushInterrupted ? 15000 : 60000)
    }, delay)
    this.checkTimer.unref()
  }
  excluded(room) {
    // Don't briefly display an unresolved login-alert sender during initial sync.
    return (
      room.lineNotices ||
      (this.syncing && !this.synced && room.name === room.id && room.id.startsWith('u'))
    )
  }
  publishUnread() {
    if (!this.onUnread) return
    let total = 0
    for (const [id, keys] of this.badges) {
      const room = this.rooms.get(id)
      if (!room?.chat || this.excluded(room) || !room.unread) this.badges.delete(id)
      else total += Math.min(keys.size, room.unread)
    }
    if (this.unreadTotal === total) return
    this.unreadTotal = total
    this.onUnread(total)
  }
  setForeground(id, focused = !!id) {
    this.foreground = id
    this.focused = focused
    if (focused) {
      this.badges.clear()
      this.publishUnread()
    }
    this.focusUntil = Date.now() + 2500
  }
  incoming(room, item) {
    if (!item.mine && item.time >= this.started && !room.memo && !this.excluded(room) && !this.focused) {
      if (!this.badges.has(room.id)) this.badges.set(room.id, new Set())
      this.badges.get(room.id).add(item.key)
      this.publishUnread()
      this.alert(room, item)
    }
  }
  alert(room, item) {
    if (
      !this.notify ||
      !this.alerts ||
      this.mode !== 'chats' ||
      this.controller.signal.aborted ||
      room.memo ||
      this.excluded(room) ||
      room.muted ||
      item.mine ||
      item.time < this.started ||
      (this.foreground === room.id && this.focusUntil > Date.now())
    )
      return
    const title = room.id === room.name ? 'LINE Linux' : room.name
    const body =
      {
        sticker: 'New sticker',
        image: 'New photo',
        video: 'New video',
        audio: 'New audio message',
        file: 'New file',
      }[item.kind] || 'New message'
    void this.notify(title, body).catch(() => {
      console.warn('LINE Linux · Desktop notification delivery failed')
    })
  }
  room(id, name) {
    if (!this.rooms.has(id)) {
      const memo = id === this.me || (this.mode === 'private' && id === this.target)
      this.rooms.set(id, {
        id,
        memo,
        name: memo ? 'Keep Memo' : name || id,
        messages: new Map(),
        time: 0,
      })
    }
    return this.rooms.get(id)
  }
  scheduleSync() {
    if (this.mode === 'private' || this.controller.signal.aborted) return
    clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      if (this.syncing) this.scheduleSync()
      else void this.list()
    }, 2000)
    this.syncTimer.unref()
  }
  async list(chatsOnly = false) {
    if (this.mode === 'private' || this.phase !== 'ready' || this.syncing) return
    this.syncing = true
    this.revision++
    try {
      const issues = await syncDirectory(this, chatsOnly)
      if (this.foreground && this.focusUntil > Date.now())
        void refreshReads(this, this.rooms.get(this.foreground))
      if (!chatsOnly) {
        this.issues = issues
        this.synced = Date.now()
      }
    } catch {
      this.issues = ['directory']
    } finally {
      this.syncing = false
      this.changed()
      if (!chatsOnly && this.cacheDir && this.synced && !this.issues?.includes('chats'))
        void this.fillHistory()
      this.publishUnread()
    }
  }
  groupFaces(room) {
    if (room.photo || !room.id.startsWith('c')) return
    const members = room.members || [...room.messages.values()].map((e) => e.item.sender)
    return [...new Set(members)]
      .filter((id) => id && id !== this.me)
      .map((id) => this.photos.get(id))
      .filter(Boolean)
      .slice(0, 2)
  }
  async resolveSenders(id) {
    if (this.senderLookup || this.controller.signal.aborted) return
    const mids = [
      ...new Set(
        [...this.rooms.get(id).messages.values()]
          .map((m) => m.item.sender)
          .concat([...(this.rooms.get(id).readers?.keys() || [])].slice(0, 50))
          .filter((id) => id && !this.names.has(id)),
      ),
    ]
    if (!mids.length) return
    this.senderLookup = true
    try {
      for (let i = 0; i < mids.length; i += 50) {
        const people = await profiles(this.client.base, mids.slice(i, i + 50))
        if (this.controller.signal.aborted) return
        for (const p of people) {
          if (p.name) this.names.set(p.id, p.name)
          if (p.photo) this.photos.set(p.id, p.photo)
        }
      }
      this.revision++
    } catch {
      /* Unavailable senders retain a short ID. */
    } finally {
      this.senderLookup = false
    }
  }
  acceptPreview(room, raw) {
    const previous = latest(room)
    this.accept(raw, false, room.id)
    const item = room.messages.get(String(raw.id))?.item
    // A single directory preview can skip messages received while we were offline.
    if (item && (!previous || compareMessages(item, previous) > 0)) {
      room.needsPage = item.key
      this.triedHistory.delete(room.id)
    }
    return item
  }
  accept(raw, live = false, expected, start = this.revision) {
    if (this.controller.signal.aborted) return
    const mine = raw.from === this.me
    const id = messageRoom(raw, this.me, expected)
    if (!id || !/^[uc]/.test(id)) return
    if (this.mode === 'private') {
      // A display name is never sufficient to select a private test destination.
      if (!this.target && live && mine && raw.text === this.marker && raw.to.startsWith('u')) {
        this.target = id
        this.marker = undefined
        this.room(id, 'Keep Memo')
      }
      if (this.target !== id) return
    }
    const unknown = !this.rooms.has(id)
    const room = this.room(id)
    if (room.lineNotices) return
    if (live) this.stopTyping(room, raw.from)
    if (!expected || live || this.mode === 'private') {
      room.chat = true
      room.changed = this.revision + 1
    }
    if (unknown && live) this.scheduleSync()
    const key = String(raw.id)
    const old = room.messages.get(key)
    if ((raw.unavailable || (!raw.text && old?.item.kind === 'text')) && old && !old.item.unavailable)
      return
    const meta = raw.contentMetadata || {}
    const body = raw.text || noticeText(meta)
    const kind = types[raw.contentType] || (body ? 'text' : old?.item.kind || 'unsupported')
    const item = {
      key,
      mine,
      reply:
        raw.relatedMessageId &&
        (!raw.messageRelationType || ['REPLY', 3].includes(raw.messageRelationType))
          ? String(raw.relatedMessageId)
          : old?.item.reply,
      sticker: kind === 'sticker' ? stickerFrom(meta) || old?.item.sticker : undefined,
      emoji: kind === 'text' ? inlineEmoji(meta.REPLACE, body) || old?.item.emoji : undefined,
      unavailable: !!raw.unavailable || (kind === 'text' && !body && !old?.item.text),
      sender: !mine && id.startsWith('c') && raw.from?.startsWith('u') ? raw.from : undefined,
      kind,
      time: Number(raw.createdTime || raw.deliveredTime || Date.now()),
      text:
        body ||
        old?.item.text ||
        (kind === 'text' ? (raw.chunks ? 'Encrypted message' : 'Message unavailable') : ''),
      name: raw.filename || old?.item.name || meta.FILE_NAME || '',
      size: Number(meta.FILE_SIZE || 0),
    }
    if (mine && item.sticker?.pack) {
      this.recentStickers.set(item.sticker.id, item.sticker)
      if (this.recentStickers.size > 60)
        this.recentStickers.delete(this.recentStickers.keys().next().value)
    }
    recordReads(room, item, old?.item.readCount)
    recordReads(room, item, raw.readCount)
    const entry = old || {}
    entry.item = item
    entry.raw = raw
    mergeReactions(entry, raw.reactions, start)
    item.reactions = summarize(entry.reactions, this.me)
    room.messages.set(key, entry)
    if (room.messages.size > 150) {
      const oldest = [...room.messages.values()].sort((a, b) => a.item.time - b.item.time)[0]
      room.messages.delete(oldest.item.key)
    }
    if (live && item.sender && !this.names.has(item.sender)) void this.resolveSenders(id)
    if (live) this.pushInterrupted = false
    if (live && !old && !mine) {
      room.unread = (room.unread || 0) + 1
      this.incoming(room, item)
    }
    room.time = Math.max(room.time, item.time)
    this.changed()
  }
  async historyRows(rows, id, start) {
    for (const row of rows) {
      try {
        await this.client.base.e2ee.decryptE2EEMessage(row)
      } catch {
        row.unavailable = true
        row.text = 'Unable to decrypt this message'
      }
      this.accept(row, false, id, start)
    }
  }
  async history(id, background = false) {
    const room = this.rooms.get(id)
    if (!room || room.lineNotices) throw Error()
    room.loading ??= this.fetchHistory(room).finally(() => {
      room.loading = undefined
    })
    const rows = await room.loading
    if (!background && !this.controller.signal.aborted) {
      room.opened = true
      void refreshReads(this, room)
      if (id.startsWith('c')) void this.resolveSenders(id)
    }
    return rows
  }
  async fetchHistory({ id }) {
    const room = this.rooms.get(id)
    if (!room || room.lineNotices) throw Error()
    const start = this.revision
    const pendingPreview = room.needsPage
    const talk = this.client.base.talk
    const request = { messageBoxId: id, messagesCount: 40 }
    const endMessageId = room.cursor
    const forChat = (rows) => (rows ?? []).filter((row) => messageRoom(row, this.me, id) === id)
    const hasCursor = endMessageId?.messageId && endMessageId.deliveredTime
    let rows = []
    try {
      rows = forChat(await talk.getRecentMessagesV2(request))
    } catch (error) {
      if (!hasCursor || ['EXCESSIVE_ACCESS', 'ABUSE_BLOCK'].includes(error?.data?.code)) throw error
    }
    if (!rows.length && hasCursor) {
      rows = forChat(
        await talk.getPreviousMessagesV2WithRequest({
          request: { ...request, endMessageId, withReadCount: true },
        }),
      )
    }
    const emptyDirect = !rows.length && phoneNotice(room)
    if (emptyDirect) {
      // Keep the phone fallback available even when the optional box lookup fails.
      rows = forChat(await noticeBox(this, room).catch(() => []))
    }
    if (this.rooms.get(id) !== room || this.controller.signal.aborted) throw Error()
    await this.historyRows(rows, id, start)
    if (rows.length && room.needsPage === pendingPreview) room.needsPage = undefined
    if (emptyDirect) this.revision++
    return rows.map((row) => ({ key: String(row.id), text: row.text }))
  }
  async refreshReactions(room) {
    if (this.phase !== 'ready' || this.mode !== 'chats' || room.memo || room.lineNotices) return
    const start = this.revision
    try {
      const rows = await this.client.base.talk.getRecentMessagesV2({
        messageBoxId: room.id,
        messagesCount: 40,
      })
      if (this.controller.signal.aborted || this.rooms.get(room.id) !== room) return
      for (const raw of rows || []) {
        const entry = room.messages.get(String(raw.id))
        if (!entry || messageRoom(raw, this.me, room.id) !== room.id) continue
        this.updateReactions(entry, raw.reactions ?? [], start)
      }
    } catch {
      /* A later history refresh reconciles missed changes. */
    }
  }
  updateReactions(entry, rows, start = this.revision) {
    if (!mergeReactions(entry, rows, start)) return
    const next = summarize(rows, this.me)
    if (JSON.stringify(next) !== JSON.stringify(entry.item.reactions)) {
      entry.item.reactions = next
      this.changed()
    }
  }
  async react(id, key, type) {
    const room = this.rooms.get(id)
    const entry = room?.messages.get(key)
    if (
      this.mode !== 'chats' ||
      this.phase !== 'ready' ||
      !room?.opened ||
      !entry ||
      entry.reacting ||
      !canReact(room, entry.item) ||
      !(type === null || reactions.some(([name]) => name === type))
    )
      throw Error()
    const mine = entry.item.reactions.find((row) => row.mine)?.type
    if ((type === null && !mine) || type === mine) return
    const base = this.client.base
    entry.reacting = true
    try {
      const reqSeq = await base.getReqseq()
      if (this.phase !== 'ready' || room.messages.get(key) !== entry || this.rooms.get(id) !== room)
        throw Error()
      const messageId = BigInt(key)
      if (type === null) await base.talk.cancelReaction({ cancelReactionRequest: { reqSeq, messageId } })
      else await base.talk.react({ id: messageId, reaction: type, reqSeq })
    } finally {
      entry.reacting = false
    }
    if (this.controller.signal.aborted || this.rooms.get(id) !== room) return
    const rows = (entry.reactions || []).filter((row) => (row?.fromUserMid ?? row?.[1]) !== this.me)
    if (type) rows.push({ fromUserMid: this.me, reactionType: { predefinedReactionType: type } })
    this.updateReactions(entry, rows)
    entry.reacted = this.revision
  }
  async setMuted(id, muted) {
    const room = this.rooms.get(id)
    if (
      this.mode !== 'chats' ||
      this.phase !== 'ready' ||
      !room ||
      room.lineNotices ||
      room.memo ||
      !(room.chat || room.friend || room.joined) ||
      typeof muted !== 'boolean' ||
      room.muting
    )
      throw Error()
    if (!!room.muted === muted) return
    room.muting = true
    try {
      const { base } = this.client
      const reqSeq = await base.getReqseq()
      if (this.controller.signal.aborted) throw Error()
      if (id.startsWith('c')) {
        await base.talk.updateChat({
          request: {
            reqSeq,
            chat: { type: 'GROUP', chatMid: id, notificationDisabled: muted },
            updatedAttribute: 'NOTIFICATION_SETTING',
          },
        })
      } else {
        await base.talk.updateContactSetting({
          reqSeq,
          mid: id,
          flag: 'CONTACT_SETTING_NOTIFICATION_DISABLE',
          value: String(muted),
        })
      }
      // A successful RPC alone doesn't mean the shared setting changed.
      if ((await readMute(base, id)) !== muted) {
        await delay(600, undefined, { signal: this.controller.signal })
        if ((await readMute(base, id)) !== muted) throw Error('Mute not confirmed')
      }
      if (this.controller.signal.aborted || this.rooms.get(id) !== room) throw Error()
      room.muted = muted
      room.muteChanged = ++this.revision
    } finally {
      room.muting = false
    }
  }
  async markRead(id, key) {
    const room = this.rooms.get(id)
    if (
      this.phase !== 'ready' ||
      this.mode === 'private' ||
      !room?.opened ||
      room.lineNotices ||
      room.memo ||
      !room.messages.has(key)
    )
      throw Error()
    if (!room.unread || room.readKey === key) return
    const last = latest(room)
    if (last.key !== key || last.unavailable) return
    if (room.pendingRead) return room.pendingRead

    const { base } = this.client
    const count = room.unread
    room.pendingRead = (async () => {
      const seq = await base.getReqseq()
      if (this.controller.signal.aborted) return
      await base.talk.sendChatChecked({ chatMid: id, lastMessageId: key, seq })
      if (this.rooms.get(id) !== room || this.controller.signal.aborted) return
      // Only retire messages that were visible when the request was made.
      if (room.readKey !== key) {
        room.readKey = key
        room.unread = latest(room).key === key ? 0 : Math.max(1, room.unread - count)
        room.changed = ++this.revision
        this.publishUnread()
      }
    })()
    try {
      await room.pendingRead
    } finally {
      room.pendingRead = undefined
    }
  }
  state(id, revision) {
    if (this.phase === 'ready' && this.revision === revision) return { unchanged: true }
    const rooms = [...this.rooms.values()]
      .filter((r) => !this.excluded(r) && (r.chat || r.joined || (r.friend && !r.hidden)))
      .sort((a, b) => b.time - a.time)
    const describe = (item) =>
      item?.sender
        ? {
            ...item,
            photo: this.photos.get(item.sender),
            author: this.names.get(item.sender) || 'Member · ' + item.sender.slice(-5),
          }
        : item
    const sorted = (room) => {
      const messages = [...room.messages.values()]
        .map((m) => ({ ...describe(m.item) }))
        .sort(compareMessages)
      if (!room.memo && id.startsWith('u')) {
        const last = messages.findLast((item) => item.mine && item.readCount)
        if (last) last.readers = [{ name: room.name, photo: room.photo }]
      } else if (room.readers) {
        const byKey = new Map(messages.map((item) => [item.key, item]))
        for (const [mid, key] of room.readers) {
          const item = byKey.get(key)
          if (item?.mine && mid !== this.me)
            (item.readers ??= []).push({
              name: this.names.get(mid) || 'Group member',
              photo: this.photos.get(mid),
            })
        }
      }
      return messages
    }
    const current = rooms.find((room) => room.id === id)
    return {
      mode: this.mode,
      phase: this.phase,
      pin: this.pin,
      error: this.error,
      saveFailed: this.saveFailed,
      cacheFailed: this.cacheFailed,
      marker: this.marker,
      revision: this.revision,
      profile: this.client?.base.profile.displayName,
      profilePhoto: photoURL(this.client?.base.profile),
      alerts: this.alerts,
      recentStickers: [...this.recentStickers.values()].reverse(),
      synced: this.synced,
      syncing: this.syncing,
      issues: this.issues,
      rooms: rooms.map((r) => ({
        id: r.id,
        draft: this.drafts.get(r.id),
        faces: this.groupFaces(r),
        typing: this.typingLabel(r),
        lastActive: r.lastActive,
        name: r.name,
        memo: r.memo,
        bot: r.bot,
        photo: r.photo,
        chat: r.chat,
        friend: r.friend && !r.hidden,
        joined: r.joined,
        status: r.status,
        unread: r.unread,
        muted: !!r.muted,
        time: r.time,
        last: describe(preview(r)),
        latestKey: latest(r)?.key,
      })),
      phoneNotice: !!(current?.opened && phoneNotice(current)),
      messages: current ? sorted(current) : [],
    }
  }
  async send(id, { text, file, preview, durationMs, asFile, stickerId, emojiId, reply }) {
    if (
      reply &&
      (this.mode !== 'chats' ||
        !this.rooms.get(id)?.messages.has(reply) ||
        file ||
        typeof reply !== 'string')
    )
      throw Error()
    const relation = reply ? { relatedMessageId: reply } : {}
    if (
      !this.rooms.has(id) ||
      this.rooms.get(id).lineNotices ||
      (this.mode === 'private' && (!this.target || this.target !== id))
    )
      throw Error()
    const { talk, obs } = this.client.base
    let raw
    if (stickerId || emojiId) {
      let payload
      if (stickerId) {
        const sticker =
          this.recentStickers.get(stickerId) || packs.flatMap(stickers).find((s) => s.id === stickerId)
        if (!sticker) throw Error()
        payload = { contentType: 'STICKER', contentMetadata: stickerMetadata(sticker) }
      } else {
        payload = { contentType: 'NONE', ...lineEmojiMetadata(emojiId), e2ee: true }
      }
      const sent = await talk.sendMessage({ to: id, ...payload, ...relation })
      raw = {
        ...sent,
        contentType: payload.contentType,
        contentMetadata: { ...sent?.contentMetadata, ...payload.contentMetadata },
      }
      text = payload.text
    } else if (file) {
      if (!file.size || file.size > limit || preview?.size > 1024 * 1024) throw Error()
      const oType = asFile ? 'file' : kindOf(file)
      raw = await obs.uploadMediaByE2EE({
        to: id,
        data: file,
        filename: file.name,
        oType,
        ...(oType === 'video' ? { preview, durationMs } : {}),
      })
    } else {
      if (!text?.trim() || text.length > 5000) throw Error()
      raw = await talk.sendMessage({ to: id, text, e2ee: true, ...relation })
    }
    if (!raw?.id) throw Error()
    this.accept({ ...raw, ...relation, from: this.me, to: id, text, filename: file?.name })
    return String(raw.id)
  }
  async download(id, key) {
    const entry = this.rooms.get(id)?.messages.get(key)
    if (!entry || entry.item.size > limit + 64) throw Error()
    const { raw, item } = entry
    if (!['image', 'file', 'video', 'audio'].includes(item.kind)) throw Error()
    const { obs } = this.client.base
    // Never follow arbitrary download URLs embedded in a chat message.
    const data = raw.chunks?.length
      ? await obs.downloadMediaByE2EE(raw)
      : await obs.downloadMessageData({ messageId: key, isPreview: false, isSquare: false })
    if (!data || data.size > limit) throw Error()
    return new File([data], data.name || item.name || item.kind, { type: data.type })
  }
  async close(logout = false) {
    const before = this.phase
    this.phase = 'closing'
    const onChange = this.storage?.changed
    if (onChange) {
      this.client?.base.off?.('update:authtoken', onChange)
      this.storage.changed = undefined
    }
    clearTimeout(this.saveTimer)
    clearTimeout(this.cacheTimer)
    await this.saving
    if (this.vault && logout) {
      try {
        await this.vault('clear')
      } catch {
        if (onChange) {
          this.storage.changed = onChange
          this.client.base.on?.('update:authtoken', onChange)
        }
        this.phase = before
        this.saveFailed = true
        this.revision++
        throw Error('Could not clear session')
      }
    } else if (this.vault && this.client && before === 'ready') {
      await this.saveSession()
    }
    if (logout && this.cacheDir) {
      const cache = this.cache || new HistoryCache(this.cacheDir, this.me || '')
      await cache.clear().catch(() => {})
    } else await this.persist()
    this.drafts.clear()
    clearTimeout(this.syncTimer)
    clearTimeout(this.checkTimer)
    this.controller.abort()
    for (const room of this.rooms.values()) {
      clearTimeout(room.receiptTimer)
      clearTimeout(room.reactionTimer)
      for (const timer of room.typing?.values() || []) clearTimeout(timer)
    }
    try {
      if (logout || !this.saved) await this.client?.base.auth.logoutZ()
    } finally {
      this.rooms.clear()
      this.publishUnread()
      this.names.clear()
      this.photos.clear()
      this.recentStickers.clear()
      this.phase = 'closed'
      this.client = undefined
    }
  }
}
