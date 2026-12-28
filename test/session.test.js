import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { BaseClient } from '@evex-dev/linejs/base'
import { Session } from '../line.js'
import { startServer } from '../server.js'

function fixture() {
  const data = { logouts: 0 }
  data.vault = async (action, value) => {
    if (action === 'load') return structuredClone(data.saved)
    if (action === 'save') data.saved = structuredClone(value)
    if (action === 'clear') {
      if (data.locked) throw Error('locked')
      delete data.saved
    }
  }
  data.client = () => {
    const c = new EventEmitter()
    c.base = Object.assign(new EventEmitter(), {
      profile: { mid: 'u1', displayName: 'Fixture' },
      authToken: 'fake-token',
      auth: {
        logoutZ: async () => {
          data.logouts++
          if (data.failRemote) throw Error('offline')
        },
      },
      talk: {
        getAllChatMids: async () => ({ memberChatMids: [] }),
        getMessageBoxes: async () => ({ messageBoxes: [] }),
      },
      relation: { getUserFriendIds: async () => ({ userFriendMids: [] }) },
    })
    c.listen = () => {}
    return c
  }
  data.login = async (auth, { storage }) => {
    await storage.set('cert:' + auth.email, 'certificate')
    await storage.set('password', auth.password)
    await storage.set('e2eeKeys:93', 'private-key')
    await storage.set('e2eeKeys:u1', 'private-key')
    await storage.set('e2eeGroupKeys:c1', 'group')
    await storage.set('reqseq', '{"talk":8}')
    return data.client()
  }
  data.tokenLogin = async ({ accessToken }, init) => {
    assert.equal(init.device, 'IOSIPAD')
    assert.equal(await init.storage.get('e2eeKeys:93'), 'private-key')
    assert.equal(await init.storage.get('reqseq'), '{"talk":8}')
    const c = data.client()
    c.base.authToken = accessToken
    return c
  }
  data.chats = true
  return data
}
test('normal quit persists an allowlisted session, token rotation and request counter, logout clears it', async () => {
  const f = fixture()
  const a = new Session(f)
  await a.start('user@example.org', 'secret')
  assert.doesNotMatch(JSON.stringify(f.saved), /secret|certificate|user@|group/)
  assert.doesNotMatch(JSON.stringify(a.state()), /fake-token|private-key|secret/)
  a.client.base.authToken = 'next-token'
  a.client.base.emit('update:authtoken', 'next-token')
  await a.storage.set('refreshToken', 'rotated')
  await delay(300)
  assert.equal(f.saved.token, 'next-token')
  assert.equal(f.saved.data.refreshToken, 'rotated')
  await a.close()
  assert.equal(f.logouts, 0)
  const b = new Session(f)
  await b.restore()
  assert.equal(b.phase, 'ready')
  assert.equal(b.client.base.authToken, 'next-token')
  await b.storage.set('reqseq', '{"talk":9}')
  await b.close(true)
  await delay(250)
  assert.equal(f.logouts, 1)
  assert.equal(f.saved, undefined)
  const c = new Session(f)
  await c.restore()
  assert.equal(c.phase, 'idle')
})
test('resume keeps offline sessions, rejects a changed account, clears revoked sessions, and skips private mode', async () => {
  const f = fixture(),
    a = new Session(f)
  await a.start('a', 'b')
  await a.close()
  const s = new Session({
    ...f,
    tokenLogin: async () => {
      throw Error('private')
    },
  })
  await s.restore()
  assert.equal(s.phase, 'paused')
  assert.ok(f.saved)
  assert.doesNotMatch(JSON.stringify(s.state()), /private/)
  s.tokenLogin = async () => ({ base: { profile: { mid: 'u2' } } })
  await s.restore()
  assert.equal(s.phase, 'paused')
  assert.equal(s.client, undefined)
  const memo = new Session({ ...f, chats: false })
  await memo.restore()
  assert.equal(memo.phase, 'idle')
  await memo.start('a', 'b')
  await memo.close()
  assert.equal(f.logouts, 1)
  assert.ok(f.saved)
  s.tokenLogin = async () => {
    throw { data: { code: 'NOT_AUTHORIZED_DEVICE' } }
  }
  await s.restore()
  assert.equal(s.phase, 'idle')
  assert.equal(f.saved, undefined)
})
test('loopback resume does not expose secrets and a failed remote logout still clears the local session', async (t) => {
  const f = fixture(),
    s = new Session(f)
  await s.start('a', 'b')
  await s.close()
  const server = await startServer(f)
  t.after(() => server.close())
  const { origin, hash } = new URL(server.url)
  let token = hash.slice(1)
  const post = async (path) =>
    (
      await fetch(origin + '/' + path, { method: 'POST', headers: { origin, 'x-session': token } })
    ).json()
  token = (await post('open')).secret
  const state = await post('state')
  assert.equal(state.phase, 'ready')
  assert.doesNotMatch(JSON.stringify(state), /fake-token|private-key/)
  f.locked = true
  assert.equal((await post('logout')).blocked, true)
  assert.ok(f.saved)
  f.locked = false
  f.failRemote = true
  assert.equal((await post('logout')).remoteFailed, true)
  assert.equal(f.saved, undefined)
  assert.equal((await post('state')).phase, 'idle')
})
test('installed LINEJS loads a synthetic profile and self keys on token resume without password login', async (t) => {
  const f = fixture(),
    a = new Session(f)
  await a.start('a', 'b')
  await a.close()
  const base = new BaseClient({ device: 'IOSIPAD' })
  t.mock.method(Object.getPrototypeOf(base.talk), 'getProfile', async function () {
    assert.equal(this.client.authToken, 'fake-token')
    assert.equal(await this.client.storage.get('e2eeKeys:93'), 'private-key')
    this.client.emit('update:authtoken', 'next-access')
    return { mid: 'u1' }
  })
  const s = new Session({ chats: true, vault: f.vault })
  s.connected = async () => {
    s.phase = 'ready'
  }
  await s.restore()
  assert.equal(s.phase, 'ready')
  assert.equal(s.client.base.profile.mid, 'u1')
  assert.equal(s.client.base.authToken, 'next-access')
})

async function cachedFixture(t) {
  const f = fixture()
  f.cacheDir = await mkdtemp('/tmp/line-cache-test-')
  t.after(() => rm(f.cacheDir, { recursive: true, force: true }))
  return f
}

const message = (n) => ({
  id: String(n),
  from: 'u2',
  to: 'u1',
  createdTime: n,
  text: 'Message ' + n,
  contentType: 'NONE',
})

test('a failed first directory sync preserves cached history until removal is confirmed', async (t) => {
  const f = await cachedFixture(t)
  const first = new Session(f)
  await first.start('a', 'b')
  first.accept(message(1))
  await first.close()

  const create = f.client
  f.client = () => {
    const client = create()
    client.base.talk.getMessageBoxes = async () => {
      throw Error('offline')
    }
    return client
  }
  const offline = new Session(f)
  await offline.restore()
  assert.deepEqual(offline.issues, ['chats'])
  await offline.close()

  f.client = () => {
    const client = create()
    client.base.talk.getMessageBoxes = async () => ({ messageBoxes: [{ id: 'u2' }] })
    return client
  }
  const recovered = new Session(f)
  await recovered.restore()
  assert.equal(recovered.state('u2').messages[0]?.text, 'Message 1')
  recovered.client.base.talk.getMessageBoxes = async () => ({ messageBoxes: [] })
  await recovered.list()
  assert.equal(recovered.rooms.has('u2'), false)
  await recovered.close()
})

test('an advanced readable preview triggers background history even across interrupted restarts', async (t) => {
  const f = await cachedFixture(t)
  const first = new Session(f)
  await first.start('a', 'b')
  first.accept(message(1))
  await first.close()

  let calls = 0
  const create = f.client
  f.client = () => {
    const client = create()
    client.base.relation.getContactsV3 = async () => ({
      responses: [{ targetUserMid: 'u2', targetProfileDetail: { profileName: 'Friend' } }],
    })
    client.base.talk.getMessageBoxes = async () => ({
      messageBoxes: [{ id: 'u2', lastMessages: [message(3)], unreadCount: 2 }],
    })
    client.base.talk.getRecentMessagesV2 = async () => {
      if (++calls === 1) throw Error('offline')
      return [message(3), message(2), message(1)]
    }
    client.base.e2ee = { decryptE2EEMessage: async () => {} }
    return client
  }
  const interrupted = new Session(f)
  await interrupted.restore()
  assert.equal(calls, 1)
  await interrupted.close()

  const resumed = new Session(f)
  await resumed.restore()
  const room = resumed.rooms.get('u2')
  await room.loading
  assert.equal(calls, 2)
  assert.deepEqual(
    resumed.state('u2').messages.map((m) => m.key),
    ['1', '2', '3'],
  )
  assert.equal(room.opened, undefined)
  assert.equal(room.unread, 2)
  await resumed.close()

  const current = new Session(f)
  await current.restore()
  assert.equal(calls, 2)
  await current.close()
})

test('encrypted history, reply drafts, and restored media stay account-bound and logout erases them', async (t) => {
  const { HistoryCache } = await import('../cache.js')
  const f = await cachedFixture(t)
  const create = f.client
  f.client = () => {
    const client = create()
    client.base.talk.getMessageBoxes = async () => ({
      messageBoxes: [{ id: 'u2', lastMessages: [], unreadCount: 0 }],
    })
    return client
  }
  const a = new Session(f)
  await a.start('a', 'b')
  a.accept({
    id: '123',
    from: 'u2',
    to: 'u1',
    text: 'synthetic text',
    createdTime: 15n,
    contentType: 'NONE',
  })
  a.accept({
    id: '125',
    from: 'u2',
    to: 'u1',
    createdTime: 19n,
    contentType: 'IMAGE',
    chunks: [Buffer.from('fake attachment')],
  })
  a.setDraft('u2', 'draft test', '123')
  await a.close()
  const path = f.cacheDir + '/history.bin'
  const bytes = await readFile(path)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  for (const str of ['synthetic text', 'draft test', 'fake attachment', f.saved.cacheKey])
    assert.equal(bytes.includes(str), false)
  await assert.rejects(new HistoryCache(f.cacheDir, 'u3', f.saved.cacheKey).load())
  const b = new Session(f)
  await b.restore()
  const state = b.state('u2')
  assert.equal(state.messages[0].text, 'synthetic text')
  assert.equal(state.rooms.find((r) => r.id === 'u2').draft.reply, '123')
  assert.equal(b.drafts.get('u2').text, 'draft test')
  assert.equal(b.room('u2').messages.get('125').raw.chunks[0].toString(), 'fake attachment')
  assert.equal(JSON.stringify(state).includes(f.saved.cacheKey), false)
  await b.close(true)
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  assert.equal(f.saved, undefined)
})
