import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../line.js'
import { EventEmitter } from 'node:events'
function service(name = 'News') {
  const client = new EventEmitter()
  const cursor = { messageId: 876543210987654321n, deliveredTime: 90n }
  const talk = {
    getMessageBoxes: async () => ({
      messageBoxes: [{ id: 'uline', unreadCount: 2, lastDeliveredMessageId: cursor }],
    }),
    getAllChatMids: async () => ({ memberChatMids: [] }),
    getRecentMessagesV2: async () => [],
    getPreviousMessagesV2WithRequest: async () => [],
  }
  client.base = {
    talk,
    profile: { mid: 'ume' },
    e2ee: { decryptE2EEMessage: async (m) => m },
    auth: { logoutZ: async () => {} },
    relation: {
      getUserFriendIds: async () => ({ userFriendMids: [] }),
      getContactsV3: async () => ({
        responses: [
          { userType: 'BOT', targetUserMid: 'uline', targetProfileDetail: { profileName: name } },
        ],
      }),
    },
  }
  client.listen = () => {}
  return { session: new Session({ chats: true, login: async () => client }), talk, cursor }
}
test('other official accounts retry empty history via the exact cursor and display senderless notices', async () => {
  const { session, talk, cursor } = service()
  talk.getPreviousMessagesV2WithRequest = async ({ request }) => {
    assert.deepEqual(request, {
      messageBoxId: 'uline',
      endMessageId: cursor,
      messagesCount: 40,
      withReadCount: true,
    })
    return [
      { id: '1', to: 'ume', text: 'Notice', contentType: 'NONE', createdTime: 88n },
      {
        id: '2',
        from: 'system',
        to: 'ume',
        contentType: 'FLEX',
        createdTime: 89n,
        contentMetadata: {
          ALT_TEXT: 'Fallback',
          FLEX_JSON: JSON.stringify({
            body: {
              contents: [
                { type: 'text', text: 'Welcome' },
                { type: 'text', text: 'Check your settings' },
              ],
            },
          }),
        },
      },
      {
        id: '3',
        from: 'uservice',
        to: 'ume',
        contentType: 22,
        createdTime: 90n,
        contentMetadata: { ALT_TEXT: 'Account details', FLEX_JSON: 'broken' },
      },
    ]
  }
  await session.start('user', 'fixture')
  await session.history('uline')
  const state = session.state('uline')
  assert.deepEqual(
    state.messages.map((m) => m.text),
    ['Notice', 'Welcome\nCheck your settings', 'Account details'],
  )
  assert.deepEqual(
    state.rooms.map((r) => r.name),
    ['News'],
  )
  assert.equal(state.rooms[0].unread, 2)
  await session.close()
})
test('service fallback preserves chat isolation and never reroutes live events', async () => {
  const { session, talk } = service()
  talk.getRecentMessagesV2 = async () => [
    { id: '5', from: 'ume', to: 'uother', text: 'outgoing' },
    { id: '6', from: 'uother', to: 'cgroup', text: 'group text' },
  ]
  await session.start('user', 'fixture')
  assert.deepEqual(await session.history('uline'), [])
  session.accept({ id: '7', to: 'ume', text: 'missing sender' }, true)
  assert.equal(session.state('uline').messages.length, 0)
  await session.close()
})

test('expanded message box recovers other service notices and ignores adjacent chats', async () => {
  const { session, talk, cursor } = service()
  const key = String(cursor.messageId)
  const receipts = []
  await session.start('user', 'fixture')
  session.client.base.getReqseq = () => 1
  talk.sendChatChecked = async (receipt) => receipts.push(receipt)
  talk.getMessageBoxes = async ({ messageBoxListRequest: req }) => {
    assert.ok(req.lastMessagesPerMessageBoxCount > 1)
    return {
      messageBoxes: [
        { id: 'uother', lastMessages: [{ id: '9', text: 'Other chat' }] },
        {
          id: 'uline',
          unreadCount: 2,
          lastDeliveredMessageId: cursor,
          lastMessages: [
            {
              id: key,
              contentType: 22,
              contentMetadata: { NOTIFICATION_TEXT: 'Sign-in alert' },
              deliveredTime: 90n,
            },
          ],
        },
      ],
    }
  }
  await session.history('uline')
  const state = session.state('uline')
  assert.deepEqual(
    state.messages.map((m) => m.text),
    ['Sign-in alert'],
  )
  assert.equal(state.phoneNotice, false)
  assert.equal(receipts.length, 0)
  await session.markRead('uline', key)
  assert.deepEqual(receipts, [{ chatMid: 'uline', lastMessageId: key, seq: 1 }])
  await session.close()
})

test('LINE login alerts stay off the desktop and badges without sending a read receipt', async (t) => {
  const { session, talk, cursor } = service('LINE')
  t.after(() => session.close())
  const counts = []
  const alerts = []
  const writes = []
  session.onUnread = (count) => counts.push(count)
  session.notify = async (...args) => alerts.push(args)
  talk.sendChatChecked = async (data) => writes.push(data)
  talk.getMessageBoxes = async () => ({
    messageBoxes: [
      { id: 'uline', unreadCount: 12, lastDeliveredMessageId: cursor },
      { id: 'uother', unreadCount: 3 },
    ],
  })
  await session.start('user', 'fixture')
  const msg = { id: 'new', from: 'uline', to: 'ume', text: 'login alert', createdTime: Date.now() }
  session.client.emit('message', { raw: msg })
  session.client.emit('event', { type: 'LINE_AUTH_NOTIFICATION', message: msg })
  await session.list(true)
  await session.list()
  const state = session.state('uline')
  assert.deepEqual(
    state.rooms.map((r) => r.id),
    ['uother'],
  )
  assert.deepEqual(state.messages, [])
  assert.deepEqual(counts, [3])
  assert.deepEqual(alerts, [])
  await assert.rejects(session.history('uline'))
  await assert.rejects(session.setMuted('uline', true))
  await assert.rejects(session.markRead('uline', 'new'))
  assert.deepEqual(writes, [])
  session.client.emit('event', { type: 'SEND_CHAT_CHECKED', param1: 'uother' })
  assert.deepEqual(counts, [3, 0])
})

test('regular friends and groups named LINE remain visible', async (t) => {
  const { session, talk, cursor } = service('LINE')
  t.after(() => session.close())
  talk.getAllChatMids = async () => ({ memberChatMids: ['cgroup'] })
  talk.getChats = async () => ({ chats: [{ chatMid: 'cgroup', chatName: 'LINE' }] })
  talk.getMessageBoxes = async () => ({
    messageBoxes: [
      { id: 'ufriend', unreadCount: 4, lastDeliveredMessageId: cursor },
      { id: 'cgroup', unreadCount: 1 },
      { id: 'uline', unreadCount: 8, lastDeliveredMessageId: cursor },
    ],
  })
  const client = await session.login()
  client.base.relation.getUserFriendIds = async () => ({ userFriendMids: ['ufriend'] })
  client.base.relation.getContactsV3 = async ({ mids }) => ({
    responses: mids.map((targetUserMid) => ({
      targetUserMid,
      userType: targetUserMid === 'ufriend' ? 'USER' : undefined,
      targetProfileDetail: { profileName: 'LINE' },
    })),
  })
  await session.start('user', 'fixture')
  assert.deepEqual(
    session
      .state()
      .rooms.map((r) => r.id)
      .sort(),
    ['cgroup', 'ufriend'],
  )
})
