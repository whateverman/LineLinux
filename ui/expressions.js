// Public LINE catalog entries. The server accepts only these sticker IDs and
// stickers that this account has previously sent in loaded conversations.
export const packs = [
  { id: '11537', name: 'Brown & Cony', first: 52002734, animated: true },
  { id: '11538', name: 'Choco & Friends', first: 51626494, animated: true },
  { id: '446', name: 'Moon', first: 1988, animated: false },
]
export const emojiProduct = '5ac1bfd5040ab15980c9b435'
export function stickers(pack) {
  return Array.from({ length: 40 }, (_, i) => ({
    id: String(pack.first + i),
    pack: pack.id,
    version: '1',
    animated: pack.animated,
  }))
}
export function stickerFrom(meta) {
  if (!/^\d{1,12}$/.test(meta.STKID)) return
  return {
    id: String(meta.STKID),
    pack: /^\d{1,12}$/.test(meta.STKPKGID) ? String(meta.STKPKGID) : '',
    version: /^\d{1,6}$/.test(meta.STKVER) ? String(meta.STKVER) : '1',
    animated: meta.STKOPT === 'A',
  }
}
export function stickerMetadata(sticker) {
  return {
    STKID: sticker.id,
    STKPKGID: sticker.pack,
    STKVER: sticker.version,
    STKTXT: '[Sticker]',
    ...(sticker.animated ? { STKOPT: 'A' } : {}),
  }
}
export function inlineEmoji(replace, text) {
  if (!replace || !text) return
  try {
    const entries = JSON.parse(replace)?.sticon?.resources
    if (!Array.isArray(entries)) return
    const valid = []
    for (const r of entries.slice(0, 100)) {
      const start = Number(r?.S),
        end = Number(r?.E)
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < (valid.at(-1)?.end ?? 0) ||
        end <= start ||
        end > text.length
      )
        continue
      if (!/^[a-f0-9]{24}$/i.test(r.productId) || !/^\d{1,5}$/.test(r.sticonId)) continue
      valid.push({ start, end, product: r.productId, id: String(r.sticonId).padStart(3, '0') })
    }
    return valid.length ? valid : undefined
  } catch {
    return
  }
}
export function lineEmojiMetadata(id) {
  if (!/^0(?:0[1-9]|1[0-9]|2[0-4])$/.test(id)) throw Error('Unknown emoji')
  const text = '(emoji)'
  const resources = [
    { S: 0, E: text.length, productId: emojiProduct, sticonId: id, version: 1, resourceType: 'STATIC' },
  ]
  return { text, contentMetadata: { REPLACE: JSON.stringify({ sticon: { resources } }) } }
}
