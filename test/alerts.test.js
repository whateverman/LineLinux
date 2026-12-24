import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../line.js'
import { fixtureLogin } from './fixture.js'
import { photoURL } from '../sync.js'
import { inlineEmoji, stickerFrom, lineEmojiMetadata } from '../ui/expressions.js'

test('only new incoming messages outside the foreground chat trigger alerts, including missed pushes', async (t) => {
  const notifications = []
  const s = new Session({
    login: fixtureLogin,
    chats: true,
    notify: async (...args) => notifications.push(args),
  })
  await s.start('test', 'fixture')
  t.after(() => s.close())
  const message = (id, from = 'u3') => ({
    id,
    from,
    to: 'uself',
    contentType: 'NONE',
    text: 'private content',
    createdTime: Date.now(),
  })
  const client = s.client
  const emit = (raw) => client.emit('message', { raw })
  await s.history('u1')
  emit({ ...message('old'), createdTime: s.started - 1 })
  emit({ ...message('mine', 'uself'), to: 'u3' })
  s.setForeground('u3')
  emit(message('visible'))
  s.room('u1').muted = true
  emit(message('muted', 'u1'))
  s.setForeground(null)
  s.alerts = false
  emit(message('off'))
  s.alerts = true
  assert.deepEqual(notifications, [])
  emit(message('new'))
  emit(message('new'))
  assert.deepEqual(notifications, [['Alex Chen', 'New message']])
  s.client.base.talk.getMessageBoxes = async () => ({
    messageBoxes: [{ id: 'u3', unreadCount: 2, lastMessages: [message('missing')] }],
  })
  await s.list(true)
  await s.list(true)
  emit(message('missing'))
  assert.equal(notifications.length, 2)
  await s.close()
  emit(message('late'))
  assert.equal(notifications.length, 2)
})

test('LINE profile paths, metadata and emoji positions are validated', () => {
  assert.equal(photoURL({ picturePath: '/image/hash' }), 'https://profile.line-scdn.net/image/hash')
  assert.equal(photoURL({ pictureStatus: 'photo-token' }), 'https://profile.line-scdn.net/photo-token')
  for (const path of ['https://bad.example/profile', '../other', '/a?b=c'])
    assert.equal(photoURL({ picturePath: path }), undefined)
  assert.equal(stickerFrom({ STKID: '1/../other' }), undefined)
  assert.equal(inlineEmoji('{bad', 'a'), undefined)
  const productId = '5ac1bfd5040ab15980c9b435'
  const resources = [
    { S: '3', E: '5', productId, sticonId: '008' },
    { S: 4, E: 5, productId, sticonId: '009' },
    { S: 6, E: 9, productId: 'bad', sticonId: '1' },
  ]
  assert.deepEqual(inlineEmoji(JSON.stringify({ sticon: { resources } }), '🎈 hi text'), [
    { start: 3, end: 5, product: productId, id: '008' },
  ])
  assert.throws(() => lineEmojiMetadata('999'))
})

test('sticker and LINE emoji use native metadata and respect Keep Memo isolation', async () => {
  const s = new Session()
  s.target = 'uself'
  s.me = 'uself'
  s.room(s.target)
  const calls = []
  s.client = {
    base: {
      profile: { mid: 'uself' },
      talk: {
        sendMessage: async (payload) => {
          calls.push(payload)
          return { id: String(calls.length) }
        },
      },
    },
  }
  await assert.rejects(s.send('uother', { stickerId: '52002734' }))
  await assert.rejects(s.send('uself', { stickerId: '99999999' }))
  await s.send('uself', { stickerId: '52002734' })
  await s.send('uself', { emojiId: '005' })
  assert.equal(calls[0].contentType, 'STICKER')
  assert.equal(calls[0].contentMetadata.STKPKGID, '11537')
  assert.equal(calls[1].e2ee, true)
  const { messages, recentStickers } = s.state('uself')
  assert.equal(messages[0].sticker.id, '52002734')
  assert.equal(recentStickers[0].id, '52002734')
  assert.equal(messages[1].emoji[0].id, '005')
})

test('mute suppresses desktop alerts, preserves unread totals and does not stick after a rejected change', async (t) => {
  const notifications = []
  const s = new Session({
    login: fixtureLogin,
    chats: true,
    notify: async (...args) => notifications.push(args),
  })
  await s.start('test', 'fixture')
  t.after(() => s.close())
  const client = s.client
  const update = client.base.talk.updateContactSetting
  await assert.rejects(s.setMuted('uself', true))
  await assert.rejects(s.setMuted('umissing', true))
  await s.setMuted('u1', true)
  const emit = (id) => client.emit('message', { raw: { id, from: 'u1', to: 'uself', text: 'Hello' } })
  emit('mute1')
  assert.equal(s.room('u1').unread, 1)
  assert.equal(notifications.length, 0)
  // A write can return successfully even though the server retained its old value.
  client.base.talk.updateContactSetting = async () => {}
  await assert.rejects(s.setMuted('u1', false))
  assert.equal(s.room('u1').muted, true)
  client.base.talk.updateContactSetting = update
  await s.setMuted('u1', false)
  emit('mute2')
  assert.equal(notifications.length, 1)
})
