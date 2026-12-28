import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BaseClient } from '@evex-dev/linejs/base'
import { Session } from '../line.js'
import { summarize } from '../ui/reactions.js'

test('aggregate reactions accept wire enums and named fields, deduplicate, hide user IDs and count unknowns', () => {
  const rows = [
    { 1: 'ua', 2: 10n, 3: { 1: 3 } },
    { fromUserMid: 'ub', reactionType: { predefinedReactionType: 'LOVE' } },
    { fromUserMid: 'ua', atMillis: 2n, reactionType: { predefinedReactionType: 'SAD' } },
    { fromUserMid: 'uc', reactionType: { predefinedReactionType: 83 } },
  ]
  assert.deepEqual(summarize(rows, 'ua'), [
    { type: 'LOVE', count: 2, mine: true },
    { type: 'other', count: 1, mine: false },
  ])
})
test('LINEJS sends native reactions and undo with exact IDs, skips invalid targets, and reconciles other devices', async () => {
  const s = new Session({ chats: true })
  const base = new BaseClient({ device: 'IOSIPAD', fetch: async () => assert.fail() })
  s.client = { base }
  base.profile = { mid: 'uself' }
  s.phase = 'ready'
  s.me = 'uself'
  const key = '6888888888888888888',
    id = 'cgroup'
  const raw = {
    from: 'uother',
    to: id,
    id: key,
    text: 'hi',
    createdTime: Date.now(),
    reactions: [{ fromUserMid: 'uother', reactionType: { predefinedReactionType: 'LOVE' } }],
  }
  s.names.set('uother', 'Friend')
  s.accept(raw)
  const room = s.room(id)
  const calls = []
  base.request.request = async (fields, method) => {
    calls.push([method, ...fields[0][2].map((f) => f[2])])
  }
  await assert.rejects(s.react(id, key, 'LOVE'))
  room.opened = true
  for (const args of [
    [id, key, 'unknown'],
    ['uother', key, 'LOVE'],
    [id, '1', 'FUN'],
  ])
    await assert.rejects(s.react(...args))
  const msg = () => s.state(id).messages[0]
  const view = () => msg().reactions
  await s.react(id, key, 'LOVE')
  assert.deepEqual(view(), [{ type: 'LOVE', count: 2, mine: true }])
  await s.react(id, key, 'FUN')
  assert.equal(view().length, 2)
  await s.react(id, key, null)
  assert.deepEqual(view(), [{ type: 'LOVE', count: 1, mine: false }])
  assert.deepEqual(calls, [
    ['react', 0, BigInt(key), [[8, 1, 3]]],
    ['react', 1, BigInt(key), [[8, 1, 4]]],
    ['cancelReaction', 2, BigInt(key)],
  ])
  base.talk.react = async () => {
    throw Error('rejected')
  }
  await assert.rejects(s.react(id, key, 'OMG'))
  assert.deepEqual(view(), [{ type: 'LOVE', count: 1, mine: false }])
  base.talk.getRecentMessagesV2 = async () => [{ ...raw, reactions: [] }]
  await s.refreshReactions(room)
  assert.deepEqual(view(), [])
  msg().time = Date.now() - 8 * 86400000
  await assert.rejects(s.react(id, key, 'NICE'))
})

test('LINEJS preserves all five reactions in mixed predefined and catalog Thrift rows', () => {
  const base = new BaseClient({ device: 'IOSIPAD', fetch: () => assert.fail('Unexpected network') })
  const product = '5ac1bfd5040ab15980c9b435'
  const catalog = (id) => ({ 2: { 1: product, 2: id, 3: 1, 4: 0 } })
  const kinds = [{ 1: 2 }, catalog('008'), { 1: 2 }, catalog('010'), catalog('011')]
  const wire = kinds.map((kind, i) => ({ 1: 'fixture-' + i, 2: 100n, 3: kind }))
  const msg = base.thrift.rename_thrift('Message', { 27: wire })
  const groups = summarize(msg.reactions, 'fixture-4')
  assert.deepEqual(
    groups.map((r) => [r.type, r.count]),
    [
      ['NICE', 2],
      ['line:' + product + ':008', 1],
      ['line:' + product + ':010', 1],
      ['line:' + product + ':011', 1],
    ],
  )
  assert.equal(groups.at(-1).mine, true)
})

for (const source of ['history', 'directory']) {
  test('a stale ' + source + ' response cannot undo a confirmed reaction', async () => {
    const s = new Session({ chats: true })
    s.phase = 'ready'
    s.me = 'ume'
    const raw = {
      id: '22',
      from: 'ua',
      to: s.me,
      createdTime: Date.now(),
      text: 'Hello',
      reactions: [],
    }
    const pending = Promise.withResolvers()
    const talk = {
      react: async () => {},
      getRecentMessagesV2: async () => pending.promise,
      getMessageBoxes: async () => ({
        messageBoxes: [{ id: 'ua', lastMessages: await pending.promise }],
      }),
    }
    s.client = {
      base: {
        profile: { mid: s.me },
        talk,
        getReqseq: async () => 1,
        e2ee: { decryptE2EEMessage: async () => {} },
        auth: { logoutZ: async () => {} },
      },
    }
    s.accept(raw)
    s.room('ua').opened = true
    const refresh = () => (source === 'history' ? s.history('ua') : s.list(true))
    const stale = refresh()
    await s.react('ua', raw.id, 'LOVE')
    pending.resolve([raw])
    await stale
    assert.deepEqual(s.state('ua').messages[0].reactions, [{ type: 'LOVE', count: 1, mine: true }])
    // A request started after confirmation can still reconcile another device's undo.
    await refresh()
    assert.deepEqual(s.state('ua').messages[0].reactions, [])
    await s.close()
  })
}
