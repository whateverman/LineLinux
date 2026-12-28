import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { autostart } from '../autostart.js'
import { Session } from '../line.js'
import { lockSession } from '../session-store.js'
import { summarize } from '../ui/reactions.js'
import { links } from '../ui/links.js'

test('automatic retrieval fills missing previews once without opening a chat or sending receipts', async () => {
  const calls = []
  const s = new Session({ chats: true, onUnread: (n) => calls.push(n) })
  s.phase = 'ready'
  s.me = 'ume'
  s.client = {
    base: {
      profile: { mid: 'ume' },
      talk: {
        getRecentMessagesV2: async ({ messageBoxId }) => {
          calls.push(messageBoxId)
          return [
            {
              from: messageBoxId,
              to: 'ume',
              id: '32',
              createdTime: 40,
              text: 'Restored preview',
              contentType: 'NONE',
            },
          ]
        },
        sendChatChecked: async () => calls.push('read'),
      },
      e2ee: { decryptE2EEMessage: async () => {} },
      auth: { logoutZ: async () => {} },
    },
  }
  const room = s.room('ua', 'A')
  Object.assign(room, { time: 40, unread: 2, chat: true })
  const skip = s.room('uline', 'LINE')
  Object.assign(skip, { lineNotices: true, time: 50, chat: true })
  s.accept({ from: 'ub', to: 'ume', text: 'Ready', createdTime: 30, id: '31', contentType: 'NONE' })
  await s.fillHistory()
  await s.fillHistory()
  assert.deepEqual(calls, ['ua'])
  assert.equal(room.opened, undefined)
  assert.equal(room.unread, 2)
  assert.equal(s.state().rooms[0].last.text, 'Restored preview')
  assert.equal(s.state().rooms[0].unread, 2)
  await s.close()
})
test('mixed LINE reactions preserve distinct custom artwork, unicode and predefined counts', () => {
  const product = '5ac1bfd5040ab15980c9b435'
  const result = summarize(
    ['NICE', 'NICE', '❤️', '👌', { 1: product, 2: '011' }].map((v, i) => ({
      fromUserMid: 'u' + i,
      reactionType: i < 2 ? { predefinedReactionType: v } : { 2: v },
    })),
    'u4',
  )
  assert.deepEqual(
    result.map((v) => [v.type, v.count]),
    [
      ['NICE', 2],
      ['unicode:❤️', 1],
      ['unicode:👌', 1],
      ['line:' + product + ':011', 1],
    ],
  )
  assert.equal(result.at(-1).mine, true)
})
test('safe local link cards keep balanced parentheses and exclude unsupported schemes and credentials', () => {
  const values = links(
    'See (https://example.org/docs/Guide_(app)), www.example.org. file:///tmp/a javascript:alert(1) https://user:pass@bad.org',
  )
  assert.deepEqual(
    values.map((l) => l.href),
    ['https://example.org/docs/Guide_(app)', 'https://www.example.org/'],
  )
})
test('per-user autostart only manages the app launcher', async (t) => {
  const dir = await mkdtemp('/tmp/line-start-test-')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const setting = autostart(dir)
  assert.equal(await setting(), false)
  await setting(true)
  assert.equal(await setting(), true)
  assert.match(
    await readFile(dir + '/autostart/org.linelinux.Desktop.desktop', 'utf8'),
    /main\.js" --background/,
  )
  await setting(false)
  assert.equal(await setting(), false)
})

test('without a tray only one regular process can start the saved session', async (t) => {
  const dir = await mkdtemp('/tmp/line-owner-test-')
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Simulate an unavailable tray and stop at the first restore attempt, before
  // touching Secret Service, opening a browser or connecting to LINE.
  const launch = (...args) => {
    const script = `
      import { Session } from './line.js'
      import { lockSession } from './session-store.js'
      import { writeSync } from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      import childProcess from 'node:child_process'
      const spawn = childProcess.spawn
      childProcess.spawn = () => spawn('/usr/bin/false')
      syncBuiltinESMExports()
      Session.prototype.restore = function () {
        if (this.mode === 'chats' && lockSession(process.env.HOME) !== undefined) process.exit(1)
        writeSync(1, this.mode)
        process.exit(0)
      }
      await import('./main.js')
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, '--', ...args], {
      env: { ...process.env, HOME: dir, LINE_BROWSER: '/usr/bin/true' },
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr)
    return child.stdout.trim()
  }
  const fd = lockSession(dir)
  assert.ok(Number.isInteger(fd))
  try {
    assert.equal(launch(), '')
    assert.equal(launch('--background'), '')
    assert.equal(launch('--memo'), 'private')
  } finally {
    closeSync(fd)
  }
  assert.equal(launch(), 'chats')
  assert.equal(launch(), 'chats')
})
