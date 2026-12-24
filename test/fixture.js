import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'

// Local, deterministic LINEJS substitute. No credentials or network calls.
export async function fixtureLogin({ onPincodeRequest }) {
  onPincodeRequest('123456')
  await new Promise((resolve) => setTimeout(resolve, 750))
  const client = new EventEmitter()
  const contacts = {
    u1: 'Mika Tanaka',
    c2: 'Weekend plans',
    u3: 'Alex Chen',
    uself: 'Test account',
    u5: 'Sam Lee',
    u6: 'Julia Park',
    c7: 'Photography club',
  }
  const rows = new Map(Object.keys(contacts).map((id) => [id, []]))
  const files = new Map()
  const now = Date.now()
  function message(id, text, minutes, mine = false) {
    const raw = {
      id: randomUUID(),
      from: mine ? 'uself' : id[0] === 'c' ? 'u3' : id,
      to: mine || id[0] === 'c' ? id : 'uself',
      contentType: 'NONE',
      createdTime: now - minutes * 60000,
      text,
    }
    rows.get(id).push(raw)
    return raw
  }
  message('u1', 'Hey! Are we still on for Saturday?', 26)
  message('u1', 'Yes! Want to meet at the station?', 23, true)
  message('u1', 'Sounds good. I’ll bring the camera 📷', 21)
  message('u1', 'Perfect, I’ll send you the route.', 19, true)
  message('u1', 'Great! Can you send the trail map too?', 9)
  message('c2', 'How about a picnic afterwards?', 34)
  message('u3', 'See you tomorrow!', 88)
  message('uself', 'Train tickets', 132, true)
  message('u5', 'Thank you 😊', 500)
  function send(to, text, file, kind, metadata) {
    const raw = message(to, text, 0, true)
    raw.createdTime = Date.now()
    if (metadata) {
      raw.contentType = kind
      raw.contentMetadata = metadata
    }
    if (file) {
      raw.chunks = ['fixture']
      raw.contentType = kind === 'gif' ? 'IMAGE' : kind.toUpperCase()
      raw.contentMetadata = { FILE_NAME: file.name, FILE_SIZE: file.size }
      files.set(raw.id, file)
    }
    const echo = {
      ...raw,
      id: randomUUID(),
      from: to,
      to: to[0] === 'c' ? to : 'uself',
      createdTime: raw.createdTime + 1,
    }
    if (file) files.set(echo.id, file)
    rows.get(to).push(echo)
    client.emit('message', { raw: echo })
    return raw
  }
  let groupUnread = 1
  const muted = new Set()
  client.base = {
    getReqseq: async () => 0,
    profile: { mid: 'uself', displayName: 'Test account' },
    relation: {
      getUserFriendIds: async () => ({ userFriendMids: ['u1', 'u3', 'u5', 'u6'] }),
      getContactsV3: async ({ mids }) => ({
        responses: mids.map((targetUserMid) => ({
          targetUserMid,
          targetProfileDetail: { profileName: contacts[targetUserMid] },
          notificationSettingEntry: { notificationSetting: { mute: muted.has(targetUserMid) } },
        })),
      }),
    },
    talk: {
      updateChat: async ({ request: { chat } }) => {
        if (chat.notificationDisabled) muted.add(chat.chatMid)
        else muted.delete(chat.chatMid)
      },
      updateContactSetting: async ({ mid, value }) => {
        if (value === 'true') muted.add(mid)
        else muted.delete(mid)
      },
      sendChatChecked: async ({ chatMid }) => {
        if (chatMid === 'c2') groupUnread = 0
      },
      getAllChatMids: async () => ({ memberChatMids: ['c2', 'c7'] }),
      getMessageBoxes: async () => ({
        messageBoxes: [...rows]
          .filter(([, r]) => r.length)
          .map(([id, r]) => ({
            id,
            unreadCount: id === 'c2' ? groupUnread : 0,
            lastMessages: r.slice(-1),
          })),
      }),
      getContacts: async ({ mids }) => mids.map((mid) => ({ mid, displayName: contacts[mid] })),
      getChats: async ({ chatMids }) => ({
        chats: chatMids.map((chatMid) => ({
          chatMid,
          chatName: contacts[chatMid],
          notificationDisabled: muted.has(chatMid),
        })),
      }),
      getRecentMessagesV2: async ({ messageBoxId }) => rows.get(messageBoxId),
      sendMessage: async ({ to, text, contentType, contentMetadata }) =>
        send(to, text, null, contentType, contentMetadata),
    },
    obs: {
      uploadMediaByE2EE: async ({ to, data, oType }) => send(to, '', data, oType),
      downloadMediaByE2EE: async (raw) => files.get(raw.id),
    },
    e2ee: { decryptE2EEMessage: async (m) => m },
    auth: { logoutZ: async () => {} },
  }
  client.listen = () => {}
  return client
}
