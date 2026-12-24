import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../line.js'
import { refreshReads } from '../receipts.js'
import { BaseClient } from '@evex-dev/linejs/base'

const first = 6888888888888888888n
function chat(id = 'cgroup') {
  const session = new Session({ chats: true })
  session.me = 'uself'
  session.phase = 'ready'
  const talk = {}
  session.client = { base: { talk, profile: { mid: 'uself' } } }
  const room = session.room(id)
  room.opened = true
  const send = (i, readCount) =>
    session.accept({
      id: String(first + BigInt(i)),
      from: 'uself',
      to: id,
      text: 'Sent',
      contentType: 'NONE',
      createdTime: 100 + i,
      readCount,
    })
  for (let i = 0; i < 4; i++) send(i)
  return {
    session,
    room,
    talk,
    send,
    counts: () => session.state(id).messages.map((m) => m.readCount || 0),
  }
}
test('group read ranges count each reader once, exclude self, preserve gaps and large IDs', async () => {
  const { session, room, talk, counts, send } = chat()
  const all = { startMessageId: first, endMessageId: first + 3n }
  talk.getMessageReadRange = async (request) => {
    assert.deepEqual(request, { chatIds: ['cgroup'], syncReason: 'INTERNAL' })
    return [
      { chatId: 'cother', ranges: { u123: [all] } },
      {
        chatId: 'cgroup',
        ranges: {
          uself: [all],
          uA: [all, all],
          uB: { 0: { 1: first, 2: first }, 1: { 1: first + 2n, 2: first + 2n } },
          uC: { startMessageId: String(first + 1n), endMessageId: String(first + 2n) },
          uD: [{ 1: first, 2: Number(first) }],
        },
      },
    ]
  }
  await refreshReads(session, room)
  assert.deepEqual(counts(), [2, 2, 3, 1])
  assert.doesNotMatch(JSON.stringify(session.state('cgroup')), /uA|uB|uC|uD/)
  send(0, 0)
  send(1, 5)
  await refreshReads(session, room)
  assert.deepEqual(counts(), [2, 5, 3, 1])
})
test('direct read status requires the peer, ignores incoming messages and never appears in Keep Memo', async () => {
  const { session, room, talk, counts } = chat('uother')
  session.accept({
    id: '9000000000000000000',
    from: 'uother',
    to: 'uself',
    readCount: 9,
    text: 'Incoming',
    createdTime: 110,
  })
  talk.getMessageReadRange = async () => [
    {
      chatId: 'uother',
      ranges: {
        uself: [{ endMessageId: first + 4n }],
        ustranger: [{ endMessageId: first + 4n }],
        uother: [{ 1: 0n, 2: first + 1n }],
      },
    },
  ]
  await refreshReads(session, room)
  assert.deepEqual(counts(), [1, 1, 0, 0, 0])
  const memo = chat('uself')
  memo.send(1, 7)
  await refreshReads(memo.session, memo.room)
  assert.deepEqual(memo.counts(), [0, 0, 0, 0])
})
test('stale ranges and unavailable receipts cannot overwrite or invent read status', async () => {
  const { session, room, talk, counts, send } = chat()
  talk.getMessageReadRange = async () => {
    throw Error('Not available')
  }
  send(0, 3)
  await refreshReads(session, room)
  assert.deepEqual(counts(), [3, 0, 0, 0])
  const later = Promise.withResolvers()
  talk.getMessageReadRange = () => later.promise
  const pending = refreshReads(session, room)
  session.controller.abort()
  later.resolve([{ chatId: room.id, ranges: { uA: [{ endMessageId: first + 3n }] } }])
  await pending
  assert.deepEqual(counts(), [3, 0, 0, 0])
})
test('LINEJS issues a read-only range lookup for the selected chat', async () => {
  const { session, room } = chat()
  const base = new BaseClient({
    device: 'IOSIPAD',
    fetch: async () => assert.fail('Unexpected network'),
  })
  const calls = []
  base.request.request = async (fields, method) => {
    calls.push([method, fields[0][2], fields[1][2]])
    return []
  }
  session.client = { base }
  await refreshReads(session, room)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'getMessageReadRange')
  assert.deepEqual(calls[0][1], [11, ['cgroup']])
  assert.equal(typeof calls[0][2], 'number')
})

test('a linked session without read ranges can refresh aggregate counts from cursor history', async () => {
  const { session, room, talk, counts } = chat()
  room.cursor = { messageId: first + 3n, deliveredTime: 101n }
  talk.getMessageReadRange = async () => {
    throw Error('Unavailable')
  }
  let requested
  talk.getPreviousMessagesV2WithRequest = async ({ request }) => {
    requested = request
    return [
      { id: String(first + 1n), readCount: 3 },
      { id: 'other', readCount: 7 },
    ]
  }
  await refreshReads(session, room)
  assert.equal(requested.withReadCount, true)
  assert.equal(requested.messageBoxId, room.id)
  assert.deepEqual(counts(), [0, 3, 0, 0])
})
