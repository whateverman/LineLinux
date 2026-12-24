import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emailLogin } from '../login.js'
import { BaseClient } from '@evex-dev/linejs/base'
import { Session } from '../line.js'
import { readFile } from 'node:fs/promises'

test('installed LINEJS accepts the email login call up to its first network request', async () => {
  let calls = 0
  const fetch = async () => {
    calls++
    throw Error('offline')
  }
  await assert.rejects(
    emailLogin(
      { email: 'test@example.org', password: 'Fixture123!', onPincodeRequest: () => {} },
      { device: 'IOSIPAD', fetch },
      () => {},
    ),
  )
  assert.ok(calls > 0)
})
test('actual LINEJS attachment preparation uses the expected message types and includes a video preview', async () => {
  const base = new BaseClient({
    device: 'IOSIPAD',
    fetch: async () => assert.fail('Unexpected network call'),
  })
  const session = new Session()
  const id = 'u' + '1'.repeat(32)
  session.target = id
  session.room(id, 'Keep Memo')
  session.client = { base }
  session.me = 'u' + '2'.repeat(32)
  const sent = []
  const parts = []
  base.obs.uploadObjectForService = async (opts) => {
    parts.push(opts)
    return { objId: 'mock-object' }
  }
  base.e2ee.encryptE2EEMessage = async () => [Buffer.from('test')]
  base.talk.sendMessage = async (opts) => {
    sent.push(opts)
    return { ...opts, id: String(sent.length) }
  }
  await session.send(id, { text: 'Hello' })
  assert.equal(sent[0].e2ee, true)
  for (const [name, type] of [
    ['bars.png', 'image/png'],
    ['motion.mp4', 'video/mp4'],
    ['check.txt', 'text/plain'],
  ]) {
    const file = new File([await readFile('samples/' + name)], name, { type })
    await session.send(id, {
      file,
      preview: new Blob([await readFile('samples/bars.png')]),
      durationMs: 2000,
    })
  }
  assert.deepEqual(
    sent.slice(1).map((m) => m.contentType),
    [1, 2, 14],
  )
  assert.ok(sent.every((m) => m.to === id))
  assert.equal(sent[2].contentMetadata.DURATION, '2000')
  assert.ok(parts.some((p) => p.obsPath.includes('emv/') && p.obsPath.endsWith('__ud-preview')))
})

test('password profile completes a simulated phone challenge and loads the account before returning', async (t) => {
  const offline = async () => assert.fail('Unexpected network call')
  const fixture = new BaseClient({ device: 'IOSIPAD', fetch: offline })
  const events = []
  t.mock.method(
    Object.getPrototypeOf(fixture.loginProcess),
    'requestEmailLogin',
    async function (email, password, pin, encrypted) {
      assert.equal(encrypted, true)
      this.client.emit('pincall', pin)
      this.client.log('response', { metadata: {} })
      this.client.log('request', { methodName: 'confirmE2EELogin' })
      this.client.log('request', { methodName: 'loginZ' })
      return 'fake-session'
    },
  )
  t.mock.method(Object.getPrototypeOf(fixture.talk), 'getProfile', async () => ({ mid: 'utest' }))
  const client = await emailLogin(
    {
      email: 'test@example.org',
      password: 'Fixture123!',
      pincode: '654321',
      onPincodeRequest: (pin) => events.push(pin),
    },
    { device: 'IOSIPAD', fetch: offline },
    (step) => events.push(step),
  )
  assert.equal(client.base.profile.mid, 'utest')
  assert.deepEqual(events, [
    '654321',
    'reading phone verification',
    'confirming device encryption',
    'opening the desktop session',
    'checking the session key',
    'loading your profile',
  ])
})

test('post-PIN failures identify the failed step and omit sensitive data without a second login', async () => {
  let attempts = 0
  const session = new Session({
    login: async (options, init, progress) => {
      attempts++
      options.onPincodeRequest('654321')
      progress('opening the desktop session')
      throw Object.assign(Error('token=secret'), {
        data: { code: 'NOT_AUTHORIZED_DEVICE', reason: options.password },
      })
    },
  })
  await session.start('test@example.org', 'Fixture123!')
  const state = session.state()
  assert.equal(attempts, 1)
  assert.equal(state.phase, 'idle')
  assert.equal(state.pin, undefined)
  assert.match(state.error, /opening the desktop session \(NOT_AUTHORIZED_DEVICE\)/)
  assert.doesNotMatch(JSON.stringify(state), /secret|654321|Fixture123|test@example/)
})

test('LINEJS constructs the read receipt with the chat, full message ID and sequence', async () => {
  const base = new BaseClient({
    device: 'IOSIPAD',
    fetch: async () => assert.fail('Unexpected network'),
  })
  const session = new Session({ chats: true })
  const calls = []
  base.request.request = async (fields, method) => calls.push({ method, fields })
  session.client = { base }
  session.phase = 'ready'
  session.me = 'ume'
  session.names.set('uother', 'Alex')
  for (const id of ['uother', 'cgroup']) {
    const raw = {
      id: '6888888888888888888',
      from: 'uother',
      to: id === 'uother' ? 'ume' : id,
      createdTime: 200,
      contentType: 'NONE',
      text: 'Hello',
    }
    session.room(id).opened = true
    session.accept(raw, true)
    await session.markRead(id, raw.id)
    assert.equal(session.room(id).unread, 0)
  }
  assert.deepEqual(
    calls.map(({ method, fields }) => [method, ...fields.slice(0, 3).map((field) => field[2])]),
    [
      ['sendChatChecked', 0, 'uother', '6888888888888888888'],
      ['sendChatChecked', 1, 'cgroup', '6888888888888888888'],
    ],
  )
})

test('LINEJS writes only the notification attribute and verifies each user and group setting', async () => {
  const base = new BaseClient({
    device: 'IOSIPAD',
    fetch: async () => assert.fail('Unexpected network'),
  })
  const calls = []
  let disabled = false
  base.request.request = async (fields, method) => {
    if (method === 'updateChat') {
      const [seq, chat, attribute] = fields[0][2].map((f) => f[2])
      const data = chat
        .filter((f) => f[2] !== undefined && !Array.isArray(f[2]))
        .map((f) => [f[1], f[2]])
      calls.push([method, seq, attribute, data])
      disabled = chat.find((f) => f[1] === 4)[2]
    } else if (method === 'updateContactSetting') {
      calls.push([method, ...fields.map((f) => f[2])])
      disabled = fields[3][2] === 'true'
    } else if (method === 'getChats') {
      return { chats: [{ chatMid: 'cgroup', notificationDisabled: disabled }] }
    } else if (method === 'getContactsV3') {
      return {
        responses: [
          {
            targetUserMid: 'uother',
            notificationSettingEntry: { notificationSetting: { mute: disabled } },
          },
        ],
      }
    } else assert.fail(method)
  }
  const s = new Session({ chats: true })
  s.phase = 'ready'
  s.client = { base }
  s.room('cgroup').chat = true
  s.room('uother').chat = true
  for (const id of ['cgroup', 'uother']) {
    await s.setMuted(id, true)
    await s.setMuted(id, false)
  }
  assert.deepEqual(calls, [
    [
      'updateChat',
      0,
      8,
      [
        [1, 0],
        [2, 'cgroup'],
        [4, true],
      ],
    ],
    [
      'updateChat',
      1,
      8,
      [
        [1, 0],
        [2, 'cgroup'],
        [4, false],
      ],
    ],
    ['updateContactSetting', 2, 'uother', 1, 'true'],
    ['updateContactSetting', 3, 'uother', 1, 'false'],
  ])
})
