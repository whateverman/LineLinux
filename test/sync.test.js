import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Session } from '../line.js'

function example() {
  const client = new EventEmitter()
  const calls = []
  const raw = { id: '52', from: 'u7', to: 'cjoined', text: 'Hi', contentType: 'NONE', createdTime: 101n }
  const talk = {
    getAllChatMids: async ({ request }) => {
      assert.equal(request.withInvitedChats, false)
      return { memberChatMids: ['cjoined', 'cquiet'], invitedChatMids: ['cother'] }
    },
    getChats: async ({ chatMids }) => ({
      chats: chatMids.map((chatMid) => ({ chatMid, chatName: 'Group ' + chatMid })),
    }),
    getMessageBoxes: async ({ messageBoxListRequest: { minChatId } }) => {
      calls.push(['boxes', minChatId])
      const first = { id: 'cjoined', lastMessages: [raw], unreadCount: 3n }
      return minChatId
        ? {
            messageBoxes: [
              first,
              { id: 'unew', lastMessages: [], lastDeliveredMessageId: { deliveredTime: 10n } },
            ],
          }
        : { messageBoxes: [first], hasNext: true }
    },
    getRecentMessagesV2: async () => [raw],
    sendChatChecked: async () => calls.push(['read']),
    sendMessage: async () => calls.push(['send']),
  }
  const relation = {
    getUserFriendIds: async ({ request }) => {
      calls.push(['friends', request.userPageToken])
      assert.equal(request.blockStatus, 'NOT_BLOCK')
      return request.userPageToken
        ? { userFriendMids: ['u0', 'uhidden', 'ufinal'] }
        : { userFriendMids: Array.from({ length: 110 }, (_, n) => 'u' + n), nextUserPageToken: 'next' }
    },
    getContactsV3: async ({ mids }) => {
      calls.push(['people', mids.length])
      return {
        responses: mids.map((targetUserMid) => ({
          targetUserMid,
          targetProfileDetail: { profileName: 'Person ' + targetUserMid },
          friendDetail: {
            user: {
              overriddenName: targetUserMid === 'u7' ? 'My friend' : '',
              hidden: targetUserMid === 'uhidden',
            },
          },
        })),
      }
    },
  }
  client.base = {
    talk,
    relation,
    profile: { mid: 'ume' },
    e2ee: { decryptE2EEMessage: async (m) => m },
    auth: { logoutZ: async () => {} },
  }
  client.listen = () => {}
  const session = new Session({ chats: true, login: async () => client })
  return { session, calls, raw, talk, relation, client }
}

test('paginated contacts, joined groups and chats stay distinct and read-only', async () => {
  const { session, calls, raw, client } = example()
  await session.start('test', 'test')
  const { rooms, issues } = session.state()
  assert.deepEqual(issues, [])
  assert.equal(rooms.filter((r) => r.friend).length, 111)
  assert.equal(rooms.filter((r) => r.joined).length, 2)
  assert.deepEqual(
    rooms.filter((r) => r.chat).map((r) => r.id),
    ['cjoined', 'unew'],
  )
  assert.ok(!rooms.some((r) => r.id === 'cother' || r.id === 'uhidden'))
  assert.equal(rooms[0].last.author, 'My friend')
  assert.equal(rooms.find((r) => r.id === 'cquiet').name, 'Group cquiet')
  assert.deepEqual(
    calls.filter((c) => c[0] === 'boxes'),
    [
      ['boxes', undefined],
      ['boxes', 'cjoined'],
    ],
  )
  assert.deepEqual(
    calls.filter((c) => c[0] === 'people').map((c) => c[1]),
    [50, 50, 13],
  )
  await session.history('cjoined')
  client.emit('message', { raw })
  assert.equal(session.state('cjoined').messages.length, 1)
  assert.equal(session.state('cjoined').rooms[0].unread, 3)
  client.emit('message', { raw: { ...raw, id: '53', text: 'New', createdTime: 200n } })
  assert.equal(session.state().rooms[0].unread, 4)
  assert.equal(session.state().rooms[0].last.text, 'New')
  client.emit('event', { type: 'SEND_CHAT_CHECKED', param1: 'cjoined' })
  assert.equal(session.state().rooms[0].unread, 0)
  assert.ok(!calls.some(([op]) => op === 'read' || op === 'send'))
  assert.doesNotThrow(() => JSON.stringify(session.state('cjoined')))
  await session.close()
})

test('refresh removes stale membership and keeps chat data when one API is unavailable', async () => {
  const { session, relation, talk } = example()
  await session.start('test', 'test')
  relation.getUserFriendIds = async () => ({ userFriendMids: ['u1'] })
  talk.getAllChatMids = async () => ({ memberChatMids: ['cquiet'] })
  talk.getMessageBoxes = async () => {
    throw Error('private-data')
  }
  await session.list()
  const after = session.state()
  assert.deepEqual(after.issues, ['chats'])
  assert.equal(after.rooms.filter((r) => r.friend).length, 1)
  assert.equal(after.rooms.filter((r) => r.joined).length, 1)
  assert.equal(after.rooms[0].last.text, 'Hi')
  assert.equal(after.rooms[0].joined, false)
  assert.ok(!JSON.stringify(after).includes('private-data'))
  await session.close()
})

test('fallback contacts, repeated pages and an incoming message during sync', async () => {
  const { session, client, relation, talk, raw } = example()
  relation.getUserFriendIds = relation.getContactsV3 = async () => {
    throw Error()
  }
  talk.getAllContactIds = async () => ['u8']
  talk.getContactsV2 = async () => ({ contacts: { u8: { contact: { displayName: 'Other' } } } })
  talk.getMessageBoxes = async () => {
    client.emit('message', { raw })
    return { messageBoxes: [{ id: 'cjoined', unreadCount: 0 }], hasNext: true }
  }
  await session.start('test', 'test')
  const after = session.state()
  assert.deepEqual(after.issues, ['chats'])
  assert.equal(after.rooms.find((r) => r.friend).name, 'Other')
  assert.equal(after.rooms[0].unread, 1)
  await session.close()
})

test('history falls back to the last delivered message cursor when the recent messages API is unavailable', async () => {
  const { session, talk } = example()
  const cursor = { messageId: 123n, deliveredTime: 1024n }
  talk.getMessageBoxes = async () => ({ messageBoxes: [{ id: 'u7', lastDeliveredMessageId: cursor }] })
  talk.getRecentMessagesV2 = async () => {
    throw Error()
  }
  talk.getPreviousMessagesV2WithRequest = async ({ request }) => {
    assert.deepEqual(request, {
      messageBoxId: 'u7',
      endMessageId: cursor,
      messagesCount: 40,
      withReadCount: true,
    })
    return [{ from: 'u7', to: 'ume', id: '123', contentType: 'NONE', text: 'Older' }]
  }
  await session.start('test', 'test')
  await session.history('u7')
  assert.equal(session.state('u7').messages[0].text, 'Older')
  await session.close()
})

test('the account self-chat is Keep Memo and a contact named Keep Memo is still a contact', async () => {
  const { session, talk, relation } = example()
  talk.getMessageBoxes = async () => ({ messageBoxes: [{ id: 'ume' }, { id: 'u7' }] })
  relation.getContactsV3 = async ({ mids }) => ({
    responses: mids.map((targetUserMid) => ({
      targetUserMid,
      targetProfileDetail: { profileName: targetUserMid === 'u7' ? 'Keep Memo' : 'Other' },
    })),
  })
  await session.start('test', 'test')
  await session.list()
  const rooms = session.state().rooms
  assert.equal(rooms.find((r) => r.id === 'ume').name, 'Keep Memo')
  assert.deepEqual(
    rooms.filter((r) => r.memo).map((r) => r.id),
    ['ume'],
  )
  await session.close()
})

test('a receipt only covers the latest displayed message and never erases newer unread messages', async () => {
  const { session, client, raw, talk } = example()
  client.base.getReqseq = async () => 44
  const { promise, resolve } = Promise.withResolvers()
  const receipts = []
  talk.sendChatChecked = async (options) => {
    receipts.push(options)
    await promise
  }
  await session.start('test', 'test')
  await assert.rejects(session.markRead('cjoined', '52'))
  await session.history('cjoined')
  await assert.rejects(session.markRead('cjoined', 'unknown'))
  const first = session.markRead('cjoined', '52')
  const duplicate = session.markRead('cjoined', '52')
  await Promise.resolve()
  assert.equal(session.room('cjoined').unread, 3)
  client.emit('message', { raw: { ...raw, id: '53', createdTime: 102n } })
  resolve()
  await Promise.all([first, duplicate])
  assert.equal(session.room('cjoined').unread, 1)
  client.emit('event', { type: 'SEND_CHAT_CHECKED', param1: 'cjoined', param2: '52' })
  assert.equal(session.room('cjoined').unread, 1)
  await session.markRead('cjoined', '52')
  assert.deepEqual(receipts, [{ chatMid: 'cjoined', lastMessageId: '52', seq: 44 }])
  await session.markRead('cjoined', '53')
  assert.equal(session.room('cjoined').unread, 0)
  assert.equal(receipts.length, 2)
  await session.close()
})

test('desktop counter ignores existing unread chats and clears on app focus', async () => {
  const { session, client, raw } = example()
  const counts = []
  session.onUnread = (n) => counts.push(n)
  session.alerts = false
  await session.start('test', 'test')
  const incoming = { ...raw, id: '55', from: 'u0', to: 'ume', createdTime: Date.now() }
  client.emit('message', { raw: incoming })
  client.emit('message', { raw: incoming })
  client.emit('message', { raw: { ...incoming, from: 'ume', to: 'u0', id: '56' } })
  assert.deepEqual(counts, [1])
  session.setForeground(null, true)
  assert.deepEqual(counts, [1, 0])
  assert.equal(session.room('cjoined').unread, 3)
  client.emit('message', { raw: { ...incoming, id: '57' } })
  session.setForeground(null, false)
  assert.deepEqual(counts, [1, 0])
  client.emit('message', { raw: { ...incoming, id: '58' } })
  assert.deepEqual(counts, [1, 0, 1])
  client.emit('event', { type: 'SEND_CHAT_CHECKED', param1: 'u0' })
  client.base.getReqseq = async () => 1
  await session.history('cjoined')
  await session.markRead('cjoined', '52')
  await session.close()
  assert.deepEqual(counts, [1, 0, 1, 0])
})

test('a full sync picks up phone mute changes even when profiles omit the setting', async () => {
  const { session, talk } = example()
  let mute = true
  talk.getNotificationSettings = async ({ request }) => {
    assert.ok(request.chatMids.includes('cjoined'))
    return { notificationSettingEntries: { cjoined: { notificationSetting: { mute } } } }
  }
  await session.start('test', 'fixture')
  assert.equal(session.state().rooms[0].muted, true)
  mute = false
  await session.list()
  assert.equal(session.state().rooms[0].muted, false)
  await session.close()
})
