// LINE Talk's predefined set, in wire order (0 and 1 are ALL and UNDO).
export const reactions = [
  ['NICE', '👍', 'Like'],
  ['LOVE', '❤️', 'Love'],
  ['FUN', '😂', 'Laugh'],
  ['AMAZING', '😮', 'Wow'],
  ['SAD', '😢', 'Sad'],
  ['OMG', '😱', 'Shocked'],
]

export function canReact(room, item) {
  return (
    !room.memo &&
    !room.bot &&
    !room.lineNotices &&
    !item.unavailable &&
    /^[1-9]\d{0,18}$/.test(item.key) &&
    BigInt(item.key) <= 9223372036854775807n &&
    item.time > Date.now() - 7 * 86400000
  )
}

// Only aggregate counts and the user's selection cross the browser boundary.
// LINEJS names only the original enum. Newer emoji arrive in additional
// Thrift fields. Accept one emoji or a validated LINE catalog reference,
// never a remote URL, free-form label or HTML.
function custom(kind) {
  const values = []
  function collect(value, depth) {
    if (depth > 4 || values.length >= 20 || value == null) return
    if (value instanceof Uint8Array) value = new TextDecoder().decode(value)
    if (typeof value === 'object') {
      for (const child of Object.values(value).slice(0, 12)) collect(child, depth + 1)
    } else {
      const str = String(value)
      if (str.length > 1024) return
      if (str.startsWith('{')) {
        try {
          collect(JSON.parse(str), depth + 1)
          return
        } catch {}
      }
      const pair = str.match(/^([a-f0-9]{24})[:/_-](\d{1,5})$/i)
      if (pair) values.push(pair[1], pair[2])
      else values.push(str)
    }
  }
  collect(kind, 0)
  const unicode = values.find((s) =>
    /^(?:\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*$/u.test(
      s,
    ),
  )
  if (unicode) return 'unicode:' + unicode
  const product = values.find((s) => /^[0-9a-f]{24}$/i.test(s))
  const id = values.find((s) => /^\d{1,5}$/.test(s))
  if (product && id) return 'line:' + product + ':' + id.padStart(3, '0')
  return 'other'
}
export function summarize(rows, self) {
  const users = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const actor = row?.fromUserMid ?? row?.[1]
    const kind = row?.reactionType ?? row?.[3] ?? row?.[4]
    const value = kind?.predefinedReactionType ?? kind?.[1]
    const at = Number(row?.atMillis ?? row?.[2]) || 0
    if (!actor || users.get(actor)?.at > at) continue
    const standard =
      typeof value === 'number'
        ? reactions[value - 2]?.[0]
        : reactions.find(([name]) => name === value)?.[0]
    const type = standard || (value === 1 || value === 'UNDO' ? null : custom(kind))
    users.set(actor, { type, at })
  }
  const groups = new Map()
  for (const [actor, { type }] of users) {
    if (!type) continue
    const group = groups.get(type) || { type, count: 0, mine: false }
    group.count++
    if (actor === self) group.mine = true
    groups.set(type, group)
  }
  return [...groups.values()]
}
