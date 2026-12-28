// Reader IDs stay in the backend. Receipts from this account's
// other devices are about our own unread badges, not who read our messages.
export function recordReads(room, item, count) {
  if (!item?.mine || room.memo || !Number.isSafeInteger(count) || count < 1) return false
  const next = room.id.startsWith('c') ? count : 1
  if ((item.readCount || 0) >= next) return false
  item.readCount = next
  return true
}

function messageId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return
  if (/^\d{1,20}$/.test(String(value))) return BigInt(value)
}

function intervals(value) {
  // LINEJS 3.6 can leave the nested Thrift fields numbered (1=start, 2=end)
  // and return a list as an object keyed by index.
  if (!value || typeof value !== 'object') return []
  const single = value.endMessageId != null || messageId(value[2]) != null
  const ranges = []
  for (const entry of single ? [value] : Object.values(value)) {
    if (!entry || typeof entry !== 'object') continue
    const start = messageId(entry.startMessageId ?? entry[1] ?? 0)
    const end = messageId(entry.endMessageId ?? entry[2])
    if (start != null && end > 0n && end >= start) ranges.push({ start, end })
  }
  return ranges
}

export async function refreshReads(session, room) {
  if (
    !room?.opened ||
    room.memo ||
    room.lineNotices ||
    session.mode !== 'chats' ||
    session.controller.signal.aborted ||
    session.rooms.get(room.id) !== room
  )
    return
  if (room.checkingReads) {
    room.readAgain = true
    return
  }
  const group = room.id.startsWith('c')
  const outgoing = [...room.messages.values()].filter(
    ({ item }) => item.mine && (group || !item.readCount),
  )
  if (!outgoing.length) return
  const talk = session.client.base.talk
  room.checkingReads = true
  try {
    const results = await talk.getMessageReadRange({ chatIds: [room.id], syncReason: 'INTERNAL' })
    if (session.controller.signal.aborted || session.rooms.get(room.id) !== room) return
    const result = results.find((entry) => entry.chatId === room.id)
    if (!result?.ranges) throw Error('No range response for this chat')
    const readers = Object.entries(result.ranges)
      .filter(([mid]) => mid.startsWith('u') && mid !== session.me && (group || mid === room.id))
      .map(([mid, entries]) => [mid, intervals(entries)])
    for (const { item } of outgoing) {
      const id = messageId(item.key)
      if (!id) continue
      const matches = readers.filter(([, ranges]) =>
        ranges.some(({ start, end }) => start <= id && id <= end),
      )
      const current = room.messages.get(item.key)
      if (!current) continue
      if (recordReads(room, current.item, matches.length)) session.changed()
      if (group)
        for (const [mid] of matches) {
          if (!room.readers) room.readers = new Map()
          const previous = room.readers.get(mid)
          if (!previous || id > BigInt(previous)) {
            room.readers.set(mid, item.key)
            session.changed()
          }
        }
    }
    if (group && room.readers) void session.resolveSenders(room.id)
  } catch {
    // Some linked sessions supply counts only with cursor-based history.
    // Don't re-render or re-decrypt messages just to update a receipt.
    const cursor = room.cursor
    if (
      !cursor?.messageId ||
      !cursor.deliveredTime ||
      session.controller.signal.aborted ||
      !talk.getPreviousMessagesV2WithRequest
    )
      return
    try {
      const rows = await talk.getPreviousMessagesV2WithRequest({
        request: { messageBoxId: room.id, endMessageId: cursor, messagesCount: 40, withReadCount: true },
      })
      if (session.controller.signal.aborted || session.rooms.get(room.id) !== room) return
      for (const raw of rows) {
        if (recordReads(room, room.messages.get(String(raw.id))?.item, raw.readCount)) session.changed()
      }
    } catch {
      // Receipts are optional. Retain any previously confirmed counts.
    }
  } finally {
    room.checkingReads = false
    if (room.readAgain) {
      room.readAgain = false
      void refreshReads(session, room)
    }
  }
}
