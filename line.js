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
import { emailLogin, loginFailure } from './login.js'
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

export class Session {
  constructor({ login = emailLogin, chats = false, notify, onUnread } = {}) {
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
  async start(email, password) {
    if (this.phase !== 'idle' || !email || !password) throw Error()
    this.error = undefined
    this.phase = 'login'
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
        { device: 'IOSIPAD' },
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
    this.pin = this.error = undefined
    this.me = this.client.base.profile.mid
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
        if (event.type === 'UPDATE_SERVICE_CHAT_NOTIFICATION_TEXT') this.scheduleSync()
        if (event.type === 'NOTIFIED_READ_MESSAGE') {
          const room = this.rooms.get(event.param1)
          if (!room?.opened || room.memo || room.lineNotices || event.param2 === this.me) return
          // A direct receipt can identify an exact outbound message even
          // when a linked device cannot fetch historic read ranges.
          if (room.id.startsWith('u') && event.param2 === room.id && event.param3) {
            const item = room.messages.get(String(event.param3))?.item
            if (recordReads(room, item, 1)) this.revision++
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
    for (const room of this.rooms.values()) {
      if (room.chat && !room.memo && !this.excluded(room) && room.unread > 0) total += room.unread
    }
    if (this.unreadTotal === total) return
    this.unreadTotal = total
    this.onUnread(total)
  }
  setForeground(id) {
    this.foreground = id
    this.focusUntil = Date.now() + 2500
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
      this.revision++
      this.publishUnread()
    }
  }
  async resolveSenders(id) {
    if (this.senderLookup || this.controller.signal.aborted) return
    const mids = [
      ...new Set(
        [...this.rooms.get(id).messages.values()]
          .map((m) => m.item.sender)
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
  accept(raw, live = false, expected) {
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
    if (!expected || live || this.mode === 'private') {
      room.chat = true
      room.changed = this.revision + 1
    }
    if (unknown && live) this.scheduleSync()
    const key = String(raw.id)
    const old = room.messages.get(key)
    const meta = raw.contentMetadata || {}
    const body = raw.text || noticeText(meta)
    const kind = types[raw.contentType] || (body ? 'text' : old?.item.kind || 'unsupported')
    const item = {
      key,
      mine,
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
    room.messages.set(key, { item, raw })
    if (room.messages.size > 150) {
      const oldest = [...room.messages.values()].sort((a, b) => a.item.time - b.item.time)[0]
      room.messages.delete(oldest.item.key)
    }
    if (live && item.sender && !this.names.has(item.sender)) void this.resolveSenders(id)
    if (live) this.pushInterrupted = false
    if (live && !old && !mine) {
      room.unread = (room.unread || 0) + 1
      this.publishUnread()
      this.alert(room, item)
    }
    room.time = Math.max(room.time, item.time)
    this.revision++
  }
  async historyRows(rows, id) {
    for (const row of rows) {
      try {
        await this.client.base.e2ee.decryptE2EEMessage(row)
      } catch {
        row.unavailable = true
        row.text = 'Unable to decrypt this message'
      }
      this.accept(row, false, id)
    }
  }
  async history(id) {
    const room = this.rooms.get(id)
    if (!room || room.lineNotices) throw Error()
    const talk = this.client.base.talk
    const request = { messageBoxId: id, messagesCount: 40 }
    const endMessageId = room.cursor
    const forChat = (rows) => (rows ?? []).filter((row) => messageRoom(row, this.me, id) === id)
    const hasCursor = endMessageId?.messageId && endMessageId.deliveredTime
    let rows = []
    try {
      rows = forChat(await talk.getRecentMessagesV2(request))
    } catch (error) {
      if (!hasCursor) throw error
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
    await this.historyRows(rows, id)
    room.opened = true
    void refreshReads(this, room)
    if (emptyDirect) this.revision++
    if (id.startsWith('c') && this.rooms.has(id)) void this.resolveSenders(id)
    return rows.map((row) => ({ key: String(row.id), text: row.text }))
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
    const sorted = (room) =>
      [...room.messages.values()].map((m) => describe(m.item)).sort(compareMessages)
    const current = rooms.find((room) => room.id === id)
    return {
      mode: this.mode,
      phase: this.phase,
      pin: this.pin,
      error: this.error,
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
        name: r.name,
        memo: r.memo,
        photo: r.photo,
        chat: r.chat,
        friend: r.friend && !r.hidden,
        joined: r.joined,
        status: r.status,
        unread: r.unread,
        muted: !!r.muted,
        time: r.time,
        last: describe(latest(r)),
      })),
      phoneNotice: !!(current?.opened && phoneNotice(current)),
      messages: current ? sorted(current) : [],
    }
  }
  async send(id, { text, file, preview, durationMs, asFile, stickerId, emojiId }) {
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
      const sent = await talk.sendMessage({ to: id, ...payload })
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
      raw = await talk.sendMessage({ to: id, text, e2ee: true })
    }
    if (!raw?.id) throw Error()
    this.accept({ ...raw, from: this.me, to: id, text, filename: file?.name })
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
  async close() {
    clearTimeout(this.syncTimer)
    clearTimeout(this.checkTimer)
    this.controller.abort()
    for (const room of this.rooms.values()) clearTimeout(room.receiptTimer)
    try {
      await this.client?.base.auth.logoutZ()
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
