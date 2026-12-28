import { recordReads } from './receipts.js'

// Directory membership and message history are independent in LINE.
// Keep successful pages if one of the other services is unavailable.
async function friends({ relation, talk }) {
  const ids = new Set(),
    tokens = new Set()
  let userPageToken
  try {
    do {
      const page = await relation.getUserFriendIds({
        request: { blockStatus: 'NOT_BLOCK', userPageToken },
      })
      for (const id of page.userFriendMids ?? []) ids.add(id)
      userPageToken = page.nextUserPageToken
      if (userPageToken && tokens.has(userPageToken)) throw Error()
      tokens.add(userPageToken)
    } while (userPageToken)
    return ids
  } catch {
    const all = await talk.getAllContactIds({ syncReason: 'INTERNAL' })
    return new Set(all)
  }
}

async function groups({ talk }) {
  const response = await talk.getAllChatMids({
    request: { withMemberChats: true, withInvitedChats: false },
    syncReason: 'INTERNAL',
  })
  return new Set(response.memberChatMids ?? [])
}

async function boxes({ talk }, onPage) {
  let minChatId
  const seen = new Set()
  while (true) {
    const messageBoxListRequest = {
      minChatId,
      messageBoxCountLimit: 100,
      lastMessagesPerMessageBoxCount: 1,
      withUnreadCount: true,
    }
    const page = await talk.getMessageBoxes({ messageBoxListRequest })
    const fresh = (page.messageBoxes ?? []).filter((box) => box.id && !seen.has(box.id))
    for (const box of fresh) seen.add(box.id)
    onPage(fresh)
    if (!page.hasNext) return
    if (!fresh.length) throw Error('Repeated chat page')
    minChatId = fresh.at(-1).id
  }
}

// Never load an arbitrary URL supplied in profile metadata.
export function photoURL(record) {
  const path = record?.picturePath || record?.pictureStatus || record?.thumbnailUrl
  if (typeof path !== 'string' || !path || path.length > 1024) return
  const relative = path.replace(/^https:\/\/profile\.line-scdn\.net\//, '').replace(/^\/+/, '')
  if (!/^[a-z0-9_=-]+(?:\/[a-z0-9_=-]+)*$/i.test(relative)) return
  return 'https://profile.line-scdn.net/' + relative
}

// Only explicit presence timestamps are meaningful. Profile snapshot times,
// status text, messages and read receipts say nothing about current availability.
function lastActive(record) {
  const value = Number(record?.lastActiveTimestampMs ?? record?.lastActiveTimeMillis)
  if (Number.isSafeInteger(value) && value > 0 && value <= Date.now()) return value
}
function legacy(c) {
  return {
    id: c.mid,
    lastActive: lastActive(c),
    lineNotices: c.displayName === 'LINE' && (c.capableBuddy || ['PROMOTION_BOT', 8].includes(c.type)),
    name: c.displayNameOverridden || c.displayName,
    hidden:
      c.hiddenFromList ||
      [2, 4, 5, 6, 'FRIEND_BLOCKED', 'RECOMMEND_BLOCKED', 'DELETED', 'DELETED_BLOCKED'].includes(
        c.status,
      ),
    status: c.statusMessage,
    photo: photoURL(c),
  }
}

export async function profiles({ relation, talk }, mids) {
  // iPad sessions can expose different versions of the contacts API.
  try {
    const { responses } = await relation.getContactsV3({ mids })
    return responses.map((r) => {
      const profile = r.targetProfileDetail
      const friend = r.friendDetail?.user || r.friendDetail?.bot
      return {
        id: r.targetUserMid,
        lastActive: lastActive(r.presence) ?? lastActive(profile),
        lineNotices:
          profile?.profileName === 'LINE' && (['BOT', 2].includes(r.userType) || !!r.friendDetail?.bot),
        name: friend?.overriddenName || profile?.profileName,
        hidden: !!(
          profile?.hiddenFromList ||
          friend?.hidden ||
          r.blockDetail?.user ||
          r.blockDetail?.bot
        ),
        status: profile?.statusMessage?.content,
        photo: photoURL(profile),
        muted: r.notificationSettingEntry?.notificationSetting?.mute,
      }
    })
  } catch {
    try {
      const { contacts } = await talk.getContactsV2({ mids })
      return Object.entries(contacts).map(([mid, entry]) => legacy({ ...entry.contact, mid }))
    } catch {
      return (await talk.getContacts({ mids })).map(legacy)
    }
  }
}

function updateBox(room, box) {
  room.cursor = box.lastDeliveredMessageId
  room.time = Math.max(room.time, Number(room.cursor?.deliveredTime || 0))
  // A directory response can lag a successful read receipt.
  const key = String(room.cursor?.messageId ?? box.lastMessages?.[0]?.id ?? '')
  const read = key && key !== '0' && (room.readKey === key || String(box.lastSeenMessageId) === key)
  room.unread = read ? 0 : Number(box.unreadCount ?? 0)
}

// Verify writes using the same sources that reflect changes made on the phone.
export async function readMute(base, id) {
  let muted
  try {
    if (id.startsWith('c')) {
      const { chats } = await base.talk.getChats({
        chatMids: [id],
        withMembers: false,
        withInvitees: false,
      })
      muted = chats.find((chat) => chat.chatMid === id)?.notificationDisabled
    } else {
      const people = await profiles(base, [id])
      muted = people.find((person) => person.id === id)?.muted
    }
  } catch {
    // Some linked devices expose only the separate notification settings API.
  }
  if (typeof muted === 'boolean') return muted
  const { notificationSettingEntries } = await base.talk.getNotificationSettings({
    request: { chatMids: [id], syncReason: 'INTERNAL' },
  })
  return notificationSettingEntries?.[id]?.notificationSetting?.mute
}

// Some chats expose a message-box summary but no regular history.
// Use the preceding chat as a pagination cursor and ignore every other box.
export async function noticeBox(session, room) {
  const start = session.revision
  const page = await session.client.base.talk.getMessageBoxes({
    messageBoxListRequest: {
      minChatId: room.before,
      messageBoxCountLimit: 3,
      lastMessagesPerMessageBoxCount: 10,
      withUnreadCount: true,
    },
  })
  const box = page.messageBoxes?.find((entry) => entry.id === room.id)
  if (!box || session.rooms.get(room.id) !== room || session.controller.signal.aborted) return []
  if (!(room.changed > start)) {
    updateBox(room, box)
    session.revision++
    session.publishUnread()
  }
  return box.lastMessages ?? []
}

export async function syncDirectory(session, chatsOnly = false) {
  const base = session.client.base
  const issues = new Set()
  const start = session.revision
  const seen = new Set()
  const missed = []
  let previousChat
  const active = () => !session.controller.signal.aborted
  async function membership(load, field, prefix, label) {
    try {
      const ids = await load(base)
      if (!active()) return
      for (const room of session.rooms.values()) room[field] = false
      for (const id of ids) if (id.startsWith(prefix) && id !== session.me) session.room(id)[field] = true
      session.revision++
    } catch {
      issues.add(label)
    }
  }
  async function conversations() {
    try {
      await boxes(base, (page) => {
        if (!active()) return
        for (const box of page) {
          const before = previousChat
          previousChat = box.id
          if (!/^[uc]/.test(box.id)) continue
          seen.add(box.id)
          if (chatsOnly && !session.rooms.has(box.id)) session.scheduleSync()
          const room = session.room(box.id)
          room.chat = true
          if (room.lineNotices) continue
          room.before = before
          room.bot = ['BOT', 6].includes(box.midType)
          if (!(room.changed > start)) {
            updateBox(room, box)
          }
          // Do not decrypt every contact's history just to display the directory.
          for (const raw of box.lastMessages ?? []) {
            const cached = room.messages.get(String(raw.id))
            if (cached) {
              recordReads(room, cached.item, raw.readCount)
              if (raw.reactions) session.updateReactions(cached, raw.reactions, start)
              continue
            }
            const item = session.acceptPreview(room, raw)
            if (session.synced && room.unread && item && !item.mine && item.time >= session.started)
              missed.push({ room, item })
          }
        }
        session.revision++
      })
      if (active() && !chatsOnly)
        for (const room of session.rooms.values()) {
          if (!seen.has(room.id) && !(room.changed > start)) room.chat = false
        }
    } catch {
      issues.add('chats')
    }
  }
  if (chatsOnly) await conversations()
  else
    await Promise.all([
      membership(friends, 'friend', 'u', 'contacts'),
      membership(groups, 'joined', 'c', 'groups'),
      conversations(),
    ])
  if (!active()) return
  for (const { room, item } of missed) {
    session.incoming(room, item)
    if (room.opened && item.kind === 'text' && item.unavailable) {
      try {
        await session.history(room.id)
      } catch {
        /* manual refresh remains available */
      }
    }
  }
  if (chatsOnly) return [...issues]
  for (const [id, room] of session.rooms) {
    // Restored rooms have no membership flags until their directory requests succeed.
    if (issues.has('chats') || issues.has(id.startsWith('c') ? 'groups' : 'contacts')) continue
    if (!room.chat && !room.friend && !room.joined) session.rooms.delete(id)
  }
  const rooms = [...session.rooms.values()].filter((r) => r.chat || r.friend || r.joined)
  const users = rooms.filter((r) => !r.memo && r.id.startsWith('u')).map((r) => r.id)
  const chats = rooms.filter((r) => r.id.startsWith('c')).map((r) => r.id)
  const needsMute = new Set(rooms.filter((r) => r.chat && !r.memo).map((r) => r.id))
  function applyMute(room, muted) {
    if (typeof muted !== 'boolean') return
    needsMute.delete(room.id)
    // Don't let a slow directory response undo a newer local mute.
    if (!room.muting && !(room.muteChanged > start)) room.muted = muted
  }
  async function batches(ids, label, fetchBatch, apply) {
    for (let i = 0; i < ids.length && active(); i += 50) {
      try {
        const data = await fetchBatch(ids.slice(i, i + 50))
        if (!active()) return
        for (const record of data) apply(record)
        session.revision++
      } catch {
        issues.add(label)
      }
    }
  }
  await Promise.all([
    batches(
      users,
      'contact names',
      (mids) => profiles(base, mids),
      (person) => {
        const room = session.rooms.get(person.id)
        if (!room || room.memo) return
        room.name = person.name || room.name
        // Never hide a regular friend or a group just because it is named LINE.
        // Some devices omit the bot flag for the bodyless login-alert account.
        if (
          person.lineNotices ||
          (person.name === 'LINE' &&
            (room.bot || (!room.friend && room.chat && room.cursor && !room.messages.size)))
        ) {
          room.lineNotices = true
          room.messages.clear()
          room.unread = 0
          needsMute.delete(room.id)
          return
        }
        room.hidden = person.hidden
        room.status = person.status
        room.lastActive = person.hidden ? undefined : person.lastActive
        room.photo = person.photo
        applyMute(room, person.muted)
        if (person.photo) session.photos.set(person.id, person.photo)
        else session.photos.delete(person.id)
        if (person.name) session.names.set(person.id, person.name)
      },
    ),
    batches(
      chats,
      'group names',
      async (chatMids) => {
        const get = (withMembers) => base.talk.getChats({ chatMids, withMembers, withInvitees: false })
        try {
          return (await get(true)).chats
        } catch {
          return (await get(false)).chats
        }
      },
      (group) => {
        const room = session.rooms.get(group.chatMid)
        if (room) {
          room.name = group.chatName || group.name || room.name
          room.photo = photoURL(group)
          const members = group.extra?.groupExtra?.memberMids
          if (members)
            room.members = Object.keys(members).filter((id) => id.startsWith('u') && id !== session.me)
          applyMute(room, group.notificationDisabled)
        }
      },
    ),
  ])
  const candidates = new Set()
  for (const room of rooms) {
    if (!room.photo && room.members)
      for (const mid of room.members.slice(0, 4))
        if (!session.photos.has(mid) && !session.names.has(mid)) candidates.add(mid)
  }
  await batches(
    [...candidates],
    'group photos',
    (mids) => profiles(base, mids),
    (p) => {
      if (p.name) session.names.set(p.id, p.name)
      if (p.photo) session.photos.set(p.id, p.photo)
    },
  )
  // Older profile responses omit notification settings. Query just those
  // conversations, without making the rest of the directory depend on it.
  const missing = [...needsMute]
  if (base.talk.getNotificationSettings) {
    for (let i = 0; i < missing.length && active(); i += 50) {
      try {
        const { notificationSettingEntries } = await base.talk.getNotificationSettings({
          request: { chatMids: missing.slice(i, i + 50), syncReason: 'INTERNAL' },
        })
        for (const [id, entry] of Object.entries(notificationSettingEntries ?? {})) {
          const room = session.rooms.get(id)
          if (room) applyMute(room, entry.notificationSetting?.mute)
        }
      } catch {
        break
      }
    }
  }
  return [...issues]
}
