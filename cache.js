// Persist the bounded message view and drafts, never the LINE client or login.
// The random 256-bit key lives only in the account's Secret Service entry.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { serialize, deserialize } from 'node:v8'

export class HistoryCache {
  constructor(dir, mid, key) {
    this.dir = dir
    this.path = join(dir, 'history.bin')
    this.key = key ? Buffer.from(key, 'base64') : randomBytes(32)
    if (this.key.length !== 32) throw Error('Invalid history key')
    this.aad = Buffer.from('line-linux/v1/' + mid)
    this.queue = Promise.resolve()
  }
  async load() {
    let data
    try {
      data = await readFile(this.path)
    } catch (e) {
      if (e.code === 'ENOENT') return
      throw e
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
    decipher.setAAD(this.aad)
    decipher.setAuthTag(data.subarray(12, 28))
    return deserialize(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]))
  }
  save(session) {
    const rooms = []
    let left = 10000
    for (const room of [...session.rooms.values()].sort((a, b) => b.time - a.time)) {
      if (room.lineNotices || room.hidden || !room.messages.size) continue
      const items = [...room.messages.values()]
        .sort((a, b) => b.item.time - a.item.time)
        .slice(0, Math.min(left, 150))
      const messages = items.map(({ item, raw, reactions }) => [item.key, { item, raw, reactions }])
      rooms.push({ id: room.id, messages, readers: room.readers, needsPage: room.needsPage })
      left -= messages.length
      if (!left) break
    }
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(this.aad)
    const encrypted = cipher.update(serialize({ rooms, drafts: session.drafts }))
    const tail = cipher.final()
    const bytes = Buffer.concat([nonce, cipher.getAuthTag(), encrypted, tail])
    const file = join(this.dir, '.history-' + randomBytes(12).toString('hex'))
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        await mkdir(this.dir, { recursive: true, mode: 0o700 })
        try {
          await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
          await rename(file, this.path)
        } finally {
          await rm(file, { force: true })
        }
      })
    return this.queue
  }
  async clear() {
    await this.queue.catch(() => {})
    await rm(this.path, { force: true })
  }
}
