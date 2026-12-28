import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { startServer } from '../server.js'
import { Session } from '../line.js'
import { fixtureLogin } from './fixture.js'
import { desktopAlert, closeNotifications } from '../notifications.js'
import { setTimeout as delay } from 'node:timers/promises'

test('private mode requires our outbound marker, locks target and ignores other conversations', async () => {
  const s = new Session({ login: fixtureLogin })
  await s.start('fixture', 'fixture')
  const marker = { text: s.marker, contentType: 'NONE', id: '1', from: 'uother', to: 'uself' }
  s.accept(marker, true)
  s.accept({ ...marker, from: 'uself', to: 'uself' }, false)
  s.accept({ ...marker, from: 'uself', to: 'cgroup' }, true)
  assert.equal(s.rooms.size, 0)
  await assert.rejects(s.send('uself', { text: 'no' }))
  s.accept({ ...marker, from: 'uself', to: 'uself' }, true)
  s.accept({ ...marker, from: 'uself', to: 'uother' }, true)
  assert.deepEqual([...s.rooms.keys()], ['uself'])
  await assert.rejects(s.send('uother', { text: 'no' }))
  await assert.rejects(s.history('uother'))
  await assert.rejects(s.download('uother', '1'))
  await s.close()
})

async function signIn(page) {
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  await page.locator('.room b', { hasText: 'Mika Tanaka' }).click()
  await page.waitForSelector('.row')
}
async function ui(t, login = fixtureLogin, chats = true, notify, themeFile, saved = {}) {
  const app = await startServer({
    ...saved,
    chats,
    notify,
    themeFile,
    login,
  })
  t.after(() => app.close())
  const browser = await chromium.launch({
    executablePath:
      process.env.LINE_BROWSER ||
      (existsSync('/opt/brave.com/brave/brave') ? '/opt/brave.com/brave/brave' : undefined),
    chromiumSandbox: true,
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1050, height: 720 } })
  const errors = []
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  const { origin, hash } = new URL(app.url)
  await page.goto(app.url)
  await page.waitForSelector(saved.vault ? '#desktop:visible' : '#credentials button:enabled')
  const rejected = async (path, headers) =>
    assert.equal((await fetch(origin + '/' + path, { method: 'POST', headers })).status, 403)
  await rejected('open', { 'X-Session': hash.slice(1), origin })
  await rejected('state', { origin })
  await rejected('theme', { origin })
  await rejected('spell', { origin })
  await rejected('state', {
    origin: 'https://example.com',
    'X-Session': await page.evaluate(() => sessionStorage.key(0) && sessionStorage.getItem('key')),
  })
  return page
}
test('email, PIN, private transfer test, logout and login failure with a simulated provider', async (t) => {
  let client
  const page = await ui(
    t,
    async (options, init) => {
      assert.equal(init.device, 'IOSIPAD')
      assert.match(options.pincode, /^\d{6}$/)
      if (options.password === 'bad') throw Error('credential-redaction-test')
      assert.equal(options.email, 'test@example.org')
      assert.equal(options.password, 'local-password')
      client = await fixtureLogin(options)
      return client
    },
    false,
  )
  assert.equal(await page.title(), 'LINE Linux')
  assert.doesNotMatch(await page.innerText('#signin'), /preview|unofficial|account at risk|demo/i)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/login.png' })
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'bad')
  await page.click('#credentials button')
  await page.waitForSelector('#error:not(:empty)')
  assert.doesNotMatch(await page.innerText('body'), /credential-redaction-test/)
  await page.fill('#password', 'local-password')
  await page.click('#credentials button')
  await page.waitForSelector('#pin:visible')
  await page.waitForSelector('#marker:visible')
  assert.equal(await page.inputValue('#password'), '')
  client.emit('message', {
    raw: {
      id: '123',
      contentType: 'NONE',
      text: await page.innerText('#marker'),
      to: 'uself',
      from: 'uself',
      createdTime: Date.now(),
    },
  })
  await page.click('#check')
  await page.click('#confirm .primary')
  await page.waitForFunction(() => document.querySelector('#status').innerText.includes('check.txt ✓'))
  assert.equal((await page.innerText('#status')).match(/✓/g).length, 4)
  await page.click('nav .settingsBtn')
  await page.click('#logoutBtn')
  await page.waitForSelector('#email:visible')
})
test('test provider echoes text and sends, receives, renders and saves identical image, MP4 and file bytes', async (t) => {
  const page = await ui(t)
  await signIn(page)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/chats.png' })
  const text = 'Hello 🌿 <img onerror=bad()>'
  await page.fill('#text', text)
  await page.press('#text', 'Enter')
  await page.waitForFunction(
    (s) => [...document.querySelectorAll('.bubble')].filter((n) => n.innerText === s).length === 2,
    text,
  )
  for (const [i, name] of ['bars.png', 'motion.mp4', 'check.txt'].entries()) {
    await page.setInputFiles('#filepicker', 'samples/' + name)
    await page.click('#sendBtn')
    const incoming = page.locator('.row:not(.mine) .media').nth(i)
    await incoming.waitFor()
    if (!i) await page.waitForFunction(() => document.querySelector('.media img')?.naturalWidth === 480)
    if (i === 1) await page.waitForFunction(() => document.querySelector('.media video')?.duration === 2)
    const pending = page.waitForEvent('download')
    if (i === 2) await incoming.locator('button').click()
    else {
      assert.equal(await incoming.getByText(name, { exact: false }).isVisible(), false)
      if (i === 1) await incoming.locator('.videoPlay').waitFor()
      await incoming.locator(i === 1 ? '.videoPlay' : 'img').click({ button: 'right' })
      await page.locator('#reactionMenu .messageAction', { hasText: 'Download' }).click()
    }
    const dl = await pending
    assert.equal(dl.suggestedFilename(), name)
    assert.deepEqual(await readFile(await dl.path()), await readFile('samples/' + name))
  }
  if (process.env.SHOTS) await page.screenshot({ path: 'test/media.png' })
  await page.fill('#filter', 'Weekend')
  await page.click('.room')
  await page.waitForSelector('.bubble')
  assert.match(await page.innerText('#title'), /Weekend/)
})

test('directory navigation, search, contact without history, group authors and refresh', async (t) => {
  const page = await ui(t)
  await signIn(page)
  assert.equal(await page.innerText('.unread'), '1')
  await page.click('#contacts')
  assert.equal(await page.locator('.room').count(), 4)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/contacts.png' })
  await page.fill('#filter', 'jULia')
  await page.click('.room')
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'Julia Park')
  assert.equal(await page.locator('.row').count(), 0)
  await page.click('#groups')
  assert.equal(await page.locator('.room').count(), 2)
  await page.getByRole('button', { name: 'Weekend plans' }).click()
  await page.waitForSelector('.groupMessage')
  assert.equal(await page.innerText('.groupMessage b'), 'Alex Chen')
  if (process.env.SHOTS) await page.screenshot({ path: 'test/groups.png' })
  await page.click('#sync')
  await page.waitForSelector('#sync:enabled')
  await page.click('#chats')
  assert.equal(await page.locator('.room').count(), 5)
  assert.equal(await page.locator('.unread').count(), 0)
  assert.equal(await page.innerText('#title'), 'Weekend plans')
})

test('badges clear only when viewed, stay cleared after sync and return for new messages', async (t) => {
  let client
  const reads = []
  const page = await ui(
    t,
    async (options) => {
      client = await fixtureLogin(options)
      const send = client.base.talk.sendChatChecked
      client.base.talk.sendChatChecked = async (options) => {
        reads.push(options)
        await send(options)
      }
      return client
    },
    true,
  )
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  await page.waitForSelector('.unread')
  const group = page.locator('.room', { hasText: 'Weekend plans' })
  assert.equal(await group.locator('.unread').innerText(), '1')
  assert.equal(reads.length, 0)
  await group.click()
  await page.waitForSelector('.groupMessage')
  await group.locator('.unread').waitFor({ state: 'detached' })
  await page.click('#sync')
  await page.waitForSelector('#sync:enabled')
  assert.equal(await group.locator('.unread').count(), 0)
  const memo = page.locator('.room', { hasText: 'Keep Memo' })
  await memo.locator('.memo').waitFor()
  await memo.click()
  await page.waitForSelector('.bubble')
  assert.equal(await page.innerText('#title'), 'Keep Memo')
  client.emit('message', {
    raw: {
      from: 'u3',
      to: 'c2',
      id: 'fixture-2',
      text: 'New',
      contentType: 'NONE',
      createdTime: Date.now(),
    },
  })
  assert.equal(await group.locator('.unread').innerText(), '1')

  assert.deepEqual(
    reads.map((m) => m.chatMid),
    ['c2'],
  )
  await group.click()
  await group.locator('.unread').waitFor({ state: 'detached' })
  assert.equal(reads[1].lastMessageId, 'fixture-2')
  await page.click('#find')
  await page.fill('#query', 'New')
  client.emit('message', {
    raw: {
      from: 'u3',
      to: 'c2',
      id: 'fixture-3',
      text: 'New from Alex',
      contentType: 'NONE',
      createdTime: Date.now() + 1,
    },
  })
  await page.getByText('New from Alex', { exact: true }).waitFor()
  assert.equal(reads.length, 2)
  await page.click('#find')
  await group.locator('.unread').waitFor({ state: 'detached' })
  assert.equal(reads[2].lastMessageId, 'fixture-3')
  const favicon = await page.evaluate(async () => {
    const img = new Image()
    img.src = document.querySelector('link[rel=icon]').href
    await img.decode()
    return img.naturalWidth
  })
  assert.ok(favicon >= 128)
})

test('a rejected LINE receipt keeps the badge and a manual refresh retries once', async (t) => {
  let attempts = 0
  const page = await ui(
    t,
    async (options) => {
      const client = await fixtureLogin(options)
      client.base.talk.sendChatChecked = async () => {
        if (++attempts === 1) throw Error('offline')
      }
      return client
    },
    true,
  )
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  await page.waitForSelector('.unread')
  assert.equal(attempts, 0)
  await page.locator('.room', { hasText: 'Weekend plans' }).click()
  await page.getByText(/Could not sync read status/).waitFor()
  assert.equal(await page.innerText('.unread'), '1')
  assert.equal(attempts, 1)
  await page.click('#refresh')
  await page.locator('.unread').waitFor({ state: 'detached' })
  assert.equal(attempts, 2)
  await page.click('#sync')
  await page.waitForSelector('#sync:enabled')
  assert.equal(await page.locator('.unread').count(), 0)
  assert.equal(attempts, 2)
})

test('login notices never appear in the chat list, search, contacts or unread counts', async (t) => {
  const page = await ui(t, async (options) => {
    const client = await fixtureLogin(options)
    const { talk, relation } = client.base
    const boxes = talk.getMessageBoxes
    talk.getMessageBoxes = async () => {
      const page = await boxes()
      page.messageBoxes.unshift({
        id: 'uline',
        unreadCount: 17,
        lastDeliveredMessageId: { deliveredTime: BigInt(Date.now()), messageId: 10n },
      })
      return page
    }
    const contacts = relation.getContactsV3
    relation.getContactsV3 = async (request) => {
      const result = await contacts(request)
      const line = result.responses.find((person) => person.targetUserMid === 'uline')
      if (line) Object.assign(line, { userType: 'BOT', targetProfileDetail: { profileName: 'LINE' } })
      return result
    }
    return client
  })
  await signIn(page)
  assert.equal(await page.innerText('#count'), '5')
  assert.equal(await page.innerText('.unread'), '1')
  await page.fill('#filter', 'LINE')
  assert.equal(await page.locator('.room').count(), 0)
  await page.click('#contacts')
  await page.fill('#filter', 'LINE')
  assert.equal(await page.locator('.room').count(), 0)
})

test('picker inserts Unicode at the caret, previews stickers and renders sent and received LINE emoji', async (t) => {
  const page = await ui(t)
  await page.route('https://stickershop.line-scdn.net/**', (route) =>
    route.fulfill({ path: 'ui/line.png', contentType: 'image/png' }),
  )
  await signIn(page)
  await page.fill('#text', 'ab')
  await page.evaluate(() => document.querySelector('#text').setSelectionRange(1, 1))
  await page.click('#smile')
  await page.click('[aria-label="😀"]')
  assert.equal(await page.inputValue('#text'), 'a😀b')
  if (process.env.SHOTS) await page.screenshot({ path: 'test/emoji.png' })
  await page.click('#stickerTab')
  assert.equal(await page.locator('#choices button').count(), 40)
  await page.click('[aria-label="Sticker 52002734"]')
  await page.waitForSelector('#preview img')
  assert.equal(await page.locator('.row .sticker').count(), 0)
  await page.click('#sendBtn')
  await page.waitForFunction(() => document.querySelectorAll('.row img.sticker').length === 2)
  assert.equal(await page.inputValue('#text'), 'a😀b')
  await page.click('#smile')
  await page.click('#lineTab')
  await page.click('[aria-label="LINE emoji 001"]')
  await page.click('#sendBtn')
  await page.waitForFunction(() => document.querySelectorAll('.row img.lineEmoji').length === 2)
  await page.click('#sendBtn')
  await page.waitForFunction(
    () => [...document.querySelectorAll('.bubble')].filter((n) => n.innerText === 'a😀b').length === 2,
  )
})

test('avatar photos for contacts, groups and senders, and desktop notification controls', async (t) => {
  const events = []
  const page = await ui(
    t,
    async (options) => {
      const c = await fixtureLogin(options)
      c.base.profile.picturePath = '/avatar/me'
      c.base.relation.getContactsV3 = async ({ mids }) => ({
        responses: mids.map((targetUserMid) => ({
          targetUserMid,
          targetProfileDetail: {
            profileName: 'Alex ' + targetUserMid,
            picturePath: '/avatar/' + targetUserMid,
          },
        })),
      })
      c.base.talk.getChats = async () => ({
        chats: [{ chatMid: 'c2', chatName: 'Weekend', picturePath: '/group/2' }],
      })
      return c
    },
    true,
    async (...args) => {
      events.push(args)
      return 77
    },
  )
  await page.route('https://profile.line-scdn.net/**', (route) =>
    route.fulfill({ path: 'ui/line.png', contentType: 'image/png' }),
  )
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  await page.waitForSelector('.room img[src$="/avatar/u1"]')
  await page.waitForSelector('.room img[src$="/group/2"]')
  await page.locator('.room', { hasText: 'Weekend' }).click()
  await page.waitForSelector('#chatPhoto img[src$="/group/2"]')
  await page.waitForSelector('.row img[src$="/avatar/u3"]')
  await page.click('nav .settingsBtn')
  const notifications = page.getByRole('button', { name: 'Notifications', exact: true })
  assert.equal(await notifications.count(), 1)
  await notifications.click()
  await page.uncheck('#alertsEnabled')
  await page.click('#testAlert')
  await page.getByText('Your desktop accepted the test notification.').waitFor()
  await page.click('#testAlert')
  await page.waitForSelector('#testAlert:enabled')
  await page.click('#notificationSettings .primary')
  await page.click('nav .settingsBtn')
  await page.waitForSelector('#menuAlerts.muted path')
  await notifications.click()
  assert.equal(await page.isChecked('#alertsEnabled'), false)
  assert.deepEqual(events, [
    ['LINE Linux', 'This is a test notification.', 0],
    ['LINE Linux', 'This is a test notification.', 77],
  ])
})

async function delayedPhotos(t, failFirst = false) {
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const downloads = []
  const page = await ui(
    t,
    async (options) => {
      const client = await fixtureLogin(options)
      const now = Date.now()
      const messages = Array.from({ length: 30 }, (_, i) => ({
        from: 'u1',
        to: 'uself',
        id: 'delay-' + i,
        createdTime: now - 30000 + i * 1000,
        contentType: i === 25 || i === 27 ? 'IMAGE' : 'NONE',
        text: 'Entry ' + i,
        chunks: i === 25 || i === 27 ? ['fixture'] : undefined,
      }))
      const recent = client.base.talk.getRecentMessagesV2
      client.base.talk.getRecentMessagesV2 = async (request) =>
        request.messageBoxId === 'u1' ? messages : recent(request)
      const bytes = await readFile('samples/bars.png')
      client.base.obs.downloadMediaByE2EE = async (raw) => {
        downloads.push(raw.id)
        if (downloads.length === 2) started.resolve()
        await gate.promise
        if (failFirst && raw.id === 'delay-27') {
          failFirst = false
          throw Error('Simulated interrupt')
        }
        return new File([bytes], raw.id + '.png', { type: 'image/png' })
      }
      return client
    },
    true,
  )
  t.after(() => gate.resolve())
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  const chat = (name) => page.locator('.room b', { hasText: name }).click()
  await chat('Mika')
  await page.waitForSelector('#message-delay-29')
  await page.waitForFunction(() => document.querySelectorAll('.media').length === 2)
  await Promise.race([
    started.promise,
    new Promise((_, reject) => setTimeout(() => reject(Error('No downloads started')), 5000).unref()),
  ])
  const loaded = async () => {
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.media img')].filter((img) => img.naturalWidth > 0).length === 2,
    )
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  }
  const gap = () =>
    page.locator('#messages').evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)
  return { page, downloads, gate, chat, loaded, gap }
}
test('late images above the newest text stay at the bottom and reopening uses cached bytes', async (t) => {
  const { page, downloads, gate, chat, loaded, gap } = await delayedPhotos(t)
  assert.ok((await gap()) < 2)
  gate.resolve()
  await loaded()
  assert.ok((await gap()) < 2, 'late images moved the last message below the viewport')
  await chat('Alex')
  await page.waitForSelector('#title:text("Alex Chen")')
  await chat('Mika')
  await loaded()
  assert.ok((await gap()) < 2)
  await page.click('#find')
  await page.fill('#query', 'Entry 29')
  await page.click('#find')
  await loaded()
  assert.deepEqual(downloads.sort(), ['delay-25', 'delay-27'])
})
test('loading media does not drag a reader back down after scrolling up', async (t) => {
  const { page, gate, loaded, gap } = await delayedPhotos(t)
  const top = await page.locator('#messages').evaluate((node) => {
    node.scrollTop = 150
    return node.scrollTop
  })
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  gate.resolve()
  await loaded()
  assert.ok((await gap()) > 300)
  assert.equal(await page.locator('#messages').evaluate((node) => node.scrollTop), top)
})

test('rapid chat switches share downloads and a failed preview retries on reopen', async (t) => {
  const { page, gate, downloads, chat, loaded, gap } = await delayedPhotos(t, true)
  await chat('Alex')
  await page.waitForSelector('#title:text("Alex Chen")')
  await chat('Mika')
  await page.waitForSelector('#message-delay-29')
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  gate.resolve()
  await page.getByText('Download unavailable · Retry').waitFor()
  assert.equal(downloads.length, 2)
  await chat('Sam')
  await page.waitForSelector('#title:text("Sam Lee")')
  assert.equal(await page.locator('.media').count(), 0)
  await chat('Mika')
  await loaded()
  assert.deepEqual(downloads.sort(), ['delay-25', 'delay-27', 'delay-27'])
  assert.ok((await gap()) < 2)
})

// This emits a real local banner only when explicitly requested. GNOME gives
// a replacement a new ID if the original sender disconnected prematurely.
test(
  'GNOME retains the test notification after the first request completes',
  { skip: process.env.LINE_TEST_BANNER !== '1' },
  async (t) => {
    const ids = []
    t.after(closeNotifications)
    const page = await ui(t, fixtureLogin, true, async (...args) => {
      const id = await desktopAlert(...args)
      ids.push(id)
      return id
    })
    await signIn(page)
    await page.click('nav .settingsBtn')
    await page.click('#menuAlerts')
    for (let i = 0; i < 2; i++) {
      if (i) await delay(1500)
      const response = page.waitForResponse((r) => r.url().endsWith('/alerts'))
      await page.click('#testAlert')
      assert.equal((await response).status(), 200)
    }
    assert.ok(ids[0] > 0)
    assert.equal(ids[1], ids[0])
    await delay(5000)
  },
)

test('reopening uses a fresh launch key and resumes the selected chat and draft', async (t) => {
  const app = await startServer({ login: fixtureLogin, chats: true })
  t.after(() => app.close())
  const browser = await chromium.launch({
    executablePath:
      process.env.LINE_BROWSER ||
      (existsSync('/opt/brave.com/brave/brave') ? '/opt/brave.com/brave/brave' : undefined),
    chromiumSandbox: true,
  })
  t.after(() => browser.close())
  const first = await browser.newPage()
  await first.goto(app.openWindow())
  await signIn(first)
  await first.locator('.room b', { hasText: 'Sam Lee' }).click()
  await first.waitForSelector('#title:text("Sam Lee")')
  const saved = first.waitForResponse(
    (r) => r.url().endsWith('/view') && r.request().postDataJSON().text === 'unsent',
  )
  await first.fill('#text', 'unsent')
  await saved
  const key = await first.evaluate(() => sessionStorage.getItem('key'))
  const origin = new URL(first.url()).origin
  await first.close()
  app.windowClosed()
  const denied = await fetch(origin + '/state', {
    method: 'POST',
    headers: { origin, 'X-Session': key },
  })
  assert.equal(denied.status, 403)
  const other = await browser.newPage()
  await other.goto(app.openWindow())
  await other.waitForSelector('#title:text("Sam Lee")')
  assert.equal(await other.inputValue('#text'), 'unsent')
  assert.equal(await other.isVisible('#signin'), false)
  await other.click('#find')
  await other.keyboard.press('Escape')
  assert.equal(await other.isVisible('#query'), false)
  assert.equal(await other.isVisible('#compose'), true)
  await other.fill('#text', 'keep this draft')
  const closed = other.waitForResponse(
    (r) => r.url().endsWith('/view') && r.request().postDataJSON().deselect,
  )
  await other.keyboard.press('Escape')
  await closed
  await other.waitForSelector('#empty:visible')
  assert.equal(await other.locator('.room.selected').count(), 0)
  assert.equal(await other.isVisible('#compose'), false)
  await other.close()
  app.windowClosed()
  const reopened = await browser.newPage()
  await reopened.goto(app.openWindow())
  await reopened.waitForSelector('#empty:visible')
  await reopened.locator('.room b', { hasText: 'Sam Lee' }).click()
  assert.equal(await reopened.inputValue('#text'), 'keep this draft')
  await reopened.click('#closeChat')
  await reopened.waitForSelector('#empty:visible')
  assert.equal(await reopened.isVisible('#closeChat'), false)
})

test('unread counters are circular for single, double and capped counts', async (t) => {
  const page = await ui(
    t,
    async (options) => {
      const client = await fixtureLogin(options)
      const boxes = client.base.talk.getMessageBoxes
      client.base.talk.getMessageBoxes = async () => {
        const result = await boxes()
        for (const [i, box] of result.messageBoxes.entries()) box.unreadCount = [2, 15, 103][i] || 0
        return result
      }
      return client
    },
    true,
  )
  await page.fill('#email', 'test@example.org')
  await page.fill('#password', 'fixture')
  await page.click('#credentials button')
  await page.waitForSelector('.unread.many')
  const counts = await page.locator('.unread').evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect()
      return [node.textContent, rect.width, rect.height, getComputedStyle(node).borderRadius, node.title]
    }),
  )
  assert.deepEqual(counts, [
    ['2', 20, 20, '50%', '2 unread'],
    ['15', 20, 20, '50%', '15 unread'],
    ['99+', 20, 20, '50%', '103 unread'],
  ])
  if (process.env.SHOTS) await page.screenshot({ path: 'test/badges.png' })
})

test('dark mode changes in place and survives a new server and browser profile', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'line-theme-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'line-linux', 'theme')
  const open = () => ui(t, undefined, true, undefined, file)
  const page = await open()
  const scheme = (p) => p.locator('html').evaluate((el) => getComputedStyle(el).colorScheme)
  assert.equal(await scheme(page), 'light')
  await signIn(page)
  await page.fill('#text', 'Draft')
  const title = await page.innerText('#title')
  await page.getByRole('button', { name: 'Settings' }).click()
  const toggle = page.getByRole('switch', { name: 'Dark mode' })
  const saved = page.waitForResponse((r) => r.url().endsWith('/theme'))
  await toggle.check()
  assert.equal((await saved).status(), 200)
  assert.equal(await readFile(file, 'utf8'), 'dark')
  assert.equal(await scheme(page), 'dark')
  assert.equal(await page.inputValue('#text'), 'Draft')
  assert.equal(await page.innerText('#title'), title)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/dark.png' })
  await page.click('#menuAlerts')
  await page.waitForSelector('#notificationSettings')
  assert.equal(await page.isVisible('#settings'), false)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/dark-dialog.png' })
  await page.keyboard.press('Escape')
  await page.click('#smile')
  await page.waitForSelector('#choices button')
  if (process.env.SHOTS) await page.screenshot({ path: 'test/dark-emoji.png' })
  await page.close()

  const next = await open()
  assert.equal(await scheme(next), 'dark')
  await next.getByRole('button', { name: 'Settings' }).click()
  assert.equal(await next.isVisible('#logoutBtn'), false)
  assert.equal(await next.isChecked('#darkMode'), true)
  if (process.env.SHOTS) await next.screenshot({ path: 'test/dark-login.png' })
  const reset = next.waitForResponse((r) => r.url().endsWith('/theme'))
  await next.press('#darkMode', 'Space')
  assert.equal((await reset).status(), 200)
  assert.equal(await next.locator('#darkMode:focus').count(), 1)
  await next.keyboard.press('Escape')
  await next.waitForSelector('#settings', { state: 'hidden' })
  await next.reload()
  assert.equal(await scheme(next), 'light')
})

test('right-click mutes a group without reading it and the header toggles direct chats', async (t) => {
  const page = await ui(t)
  const prevented = (selector) =>
    page
      .locator(selector)
      .first()
      .evaluate(
        (node) => !node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      )
  assert.equal(await prevented('#email'), true)
  await signIn(page)
  for (const selector of ['.bubble', '#text', 'nav', '#title'])
    assert.equal(await prevented(selector), true)
  assert.equal(await page.isVisible('#chatMenu'), false)
  const group = page.locator('.room', { hasText: 'Weekend plans' })
  await group.click({ button: 'right' })
  await page.getByRole('button', { name: 'Mute', exact: true }).click()
  await group.locator('[aria-label="Muted"]').waitFor()
  assert.equal(await page.innerText('#title'), 'Mika Tanaka')
  assert.equal(await group.locator('.unread').innerText(), '1')
  await group.click({ button: 'right' })
  if (process.env.SHOTS) await page.screenshot({ path: 'test/mute.png' })
  await page.getByRole('button', { name: 'Unmute', exact: true }).click()
  await group.locator('[aria-label="Muted"]').waitFor({ state: 'detached' })
  await page.click('#muteChat')
  await page.waitForSelector('#muteChat[title="Unmute chat"]')
  await page.click('#muteChat')
  await page.waitForSelector('#muteChat[title="Mute chat"]')
  await page.locator('.room', { hasText: 'Keep Memo' }).click()
  await page.waitForSelector('#title:text("Keep Memo")')
  assert.equal(await page.isVisible('#muteChat'), false)
})

test('unconfirmed desktop mute leaves the bell unchanged and a confirmed retry clears the error', async (t) => {
  const page = await ui(t, async (options) => {
    const client = await fixtureLogin(options)
    const talk = client.base.talk
    const update = talk.updateContactSetting
    talk.updateContactSetting = async () => {
      talk.updateContactSetting = update
    }
    return client
  })
  await signIn(page)
  await page.click('#muteChat')
  await page.getByText(/LINE didn’t confirm/).waitFor()
  assert.equal(await page.getAttribute('#muteChat', 'title'), 'Mute chat')
  await page.click('#muteChat')
  await page.waitForSelector('#muteChat[title="Unmute chat"]')
  assert.equal(await page.isVisible('#status'), false)
  await page.click('#sync')
  await page.waitForSelector('#sync:enabled')
  assert.equal(await page.getAttribute('#muteChat', 'title'), 'Unmute chat')
})

test('local spelling offers corrections only in the draft and preserves text, undo and chat menus', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'line-spell-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const page = await ui(t, fixtureLogin, true, undefined, join(dir, 'theme'))
  const requests = []
  page.on('request', (req) => {
    if (req.url().endsWith('/spell')) requests.push(req.postDataJSON())
  })
  await signIn(page)
  assert.deepEqual(requests, [])
  const draft = 'Hello 🌿 speling, and speling! https://example.org/wrold abc@misspelld.test 中文'
  await page.fill('#text', draft)
  const marks = page.locator('#spellMarks span')
  await marks.first().waitFor()
  assert.deepEqual(await marks.allTextContents(), ['speling', 'speling'])
  assert.deepEqual(requests[0], { words: ['Hello', 'speling', 'and'] })
  const clickWord = async (mark) => {
    const box = await mark.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
    await page.waitForSelector('#spellMenu:popover-open')
  }
  await clickWord(marks.nth(1))
  assert.equal(await page.isVisible('#chatMenu'), false)
  await page.getByRole('button', { name: 'spelling', exact: true }).click()
  assert.equal(await page.inputValue('#text'), draft.replace('speling!', 'spelling!'))
  await page.press('#text', 'Control+z')
  assert.equal(await page.inputValue('#text'), draft)
  await marks.first().waitFor()
  await clickWord(marks.first())
  await page.getByText('Ignore word', { exact: true }).click()
  await page.waitForSelector('#spellMarks span', { state: 'detached' })
  await page.fill('#text', 'speling and recieve')
  await page.locator('#spellMarks span', { hasText: 'recieve' }).waitFor()
  assert.deepEqual(await marks.allTextContents(), ['recieve'])
  await page.press('#text', 'Shift+F10')
  await page.waitForSelector('#spellMenu:popover-open')
  await page.keyboard.press('Enter')
  assert.equal(await page.inputValue('#text'), 'speling and receive')
  await page.locator('.room', { hasText: 'Weekend plans' }).click({ button: 'right' })
  await page.waitForSelector('#chatMenu:popover-open')
  await page.keyboard.press('Escape')
  await page.fill('#text', 'Hello\n'.repeat(12) + 'mispelled')
  await page.locator('#text').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await marks.first().waitFor()
  await clickWord(marks.first())
  await page.getByRole('button', { name: 'misspelled', exact: true }).click()
  assert.equal(await page.inputValue('#text'), 'Hello\n'.repeat(12) + 'misspelled')
  if (process.env.SHOTS) {
    await page.click('nav .settingsBtn')
    await page.check('#darkMode')
    await page.keyboard.press('Escape')
    await page.fill('#text', 'Could you send me the trail map when you recieve it?')
    await marks.first().waitFor()
    await clickWord(marks.first())
    await page.screenshot({ path: 'test/spelling.png' })
    await page.keyboard.press('Escape')
  }
  await page.fill('#text', 'mispelled')
  await marks.first().waitFor()
  await page.locator('.room', { hasText: 'Sam Lee' }).click()
  assert.equal(await marks.count(), 0)
  assert.equal(await page.inputValue('#text'), '')
})

test('sent messages show live direct and group read status without replacing message content', async (t) => {
  let client
  const first = 6888888888888888888n
  const seen = {}
  const page = await ui(t, async (options) => {
    client = await fixtureLogin(options)
    const talk = client.base.talk
    const recent = talk.getRecentMessagesV2
    talk.getRecentMessagesV2 = async (request) => {
      const rows = await recent(request)
      if (request.messageBoxId === 'u1') {
        rows[1].id = String(first)
        rows[1].readCount = 1
        rows[3].id = String(first + 1n)
      }
      if (request.messageBoxId === 'c2' && rows.length === 1)
        rows.push({
          id: String(first + 2n),
          from: 'uself',
          to: 'c2',
          createdTime: Date.now() - 40000,
          text: 'I’ll bring the picnic blanket.',
          contentType: 'NONE',
        })
      return rows
    }
    talk.getMessageReadRange = async ({ chatIds: [id] }) => [{ chatId: id, ranges: seen[id] || {} }]
    return client
  })
  await signIn(page)
  const notify = (id, reader) =>
    client.emit('event', { type: 'NOTIFIED_READ_MESSAGE', param1: id, param2: reader })
  const labels = page.locator('.mine .receipt')
  assert.deepEqual(await labels.allTextContents(), ['Read', ''])
  assert.equal(await page.locator('.row:not(.mine) .receipt').count(), 0)
  const last = await page.locator('.mine .bubble').last().elementHandle()
  const originalTime = await page.locator('.mine time').last().innerText()
  client.emit('event', {
    type: 'NOTIFIED_READ_MESSAGE',
    param1: 'u1',
    param2: 'u1',
    param3: String(first + 1n),
  })
  await page.waitForFunction(() => document.querySelectorAll('.receipt')[1]?.textContent === 'Read')
  assert.equal(await last.evaluate((node) => node.isConnected), true)
  assert.equal(await page.locator('.mine time').last().innerText(), originalTime)
  await page.locator('.room', { hasText: 'Weekend plans' }).click()
  await page.waitForSelector('.groupMessage')
  const entry = { 1: first, 2: first + 2n }
  seen.c2 = { u1: [entry, entry], u3: [entry], uself: [entry] }
  notify('c2', 'u1')
  notify('c2', 'u1')
  notify('c2', 'u3')
  await page.locator('.receipt', { hasText: 'Read 2' }).waitFor()
  assert.deepEqual(await labels.allTextContents(), ['Read 2'])
  assert.equal(await page.locator('.readerBar .reader').count(), 2)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/receipts.png' })
  await page.locator('.room', { hasText: 'Keep Memo' }).click()
  await page.waitForSelector('#title:text("Keep Memo")')
  await page.getByText('Train tickets', { exact: true }).last().waitFor()
  assert.equal(await labels.count(), 0)
})

test('reaction picker, change, undo and live updates keep the same message and video', async (t) => {
  const calls = []
  let client
  const page = await ui(t, async (options) => {
    client = await fixtureLogin(options)
    const talk = client.base.talk
    const raw = (await talk.getRecentMessagesV2({ messageBoxId: 'u1' })).at(-1)
    raw.id = '6888888888888888888'
    raw.reactions = [{ fromUserMid: 'u1', reactionType: { predefinedReactionType: 'LOVE' } }]
    const upload = client.base.obs.uploadMediaByE2EE
    talk.react = async ({ id, reaction }) => {
      calls.push([String(id), reaction])
    }
    talk.cancelReaction = async ({ cancelReactionRequest }) =>
      calls.push([String(cancelReactionRequest.messageId), null])
    client.base.obs.uploadMediaByE2EE = async (opts) => {
      const sent = await upload(opts)
      sent.id = '6888888888888888889'
      return sent
    }
    const download = client.base.obs.downloadMediaByE2EE
    client.base.obs.downloadMediaByE2EE = async (m) =>
      m.id === '6888888888888888889'
        ? new File([await readFile('samples/motion.mp4')], 'motion.mp4', { type: 'video/mp4' })
        : download(m)
    return client
  })
  await signIn(page)
  const row = page.locator('#message-6888888888888888888')
  const bubble = await row.locator('.bubble').elementHandle()
  await row.locator('.bubble').click({ button: 'right' })
  assert.equal(await page.locator('#reactionMenu button:not(.messageAction)').count(), 6)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/reactions.png' })
  await page.click('#reactionMenu [title=Love]')
  await row.locator('.reactionChip[aria-pressed=true]').waitFor()
  assert.equal(await row.locator('.reactionChip').innerText(), '❤️ 2')
  await row.hover()
  await row.locator('.reactBtn').click()
  await page.click('#reactionMenu [title=Laugh]')
  await row.locator('.reactionChip[title^=Laugh]').waitFor()
  await row.locator('.reactionChip[title^=Laugh]').click()
  await page.click('#reactionMenu [aria-pressed=true]')
  await row.locator('.reactionChip[aria-pressed=true]').waitFor({ state: 'detached' })
  assert.deepEqual(
    calls.map((c) => c[1]),
    ['LOVE', 'FUN', null],
  )
  assert.ok(await bubble.evaluate((n) => n.isConnected))
  const raw = (await client.base.talk.getRecentMessagesV2({ messageBoxId: 'u1' })).at(-1)
  raw.reactions = [{ fromUserMid: 'u1', reactionType: { predefinedReactionType: 'NICE' } }]
  client.emit('event', { type: 'NOTIFIED_SEND_REACTION', param1: 'u1' })
  await row.locator('.reactionChip[title^=Like]').waitFor()
  await page.setInputFiles('#filepicker', 'samples/motion.mp4')
  await page.click('#sendBtn')
  const sent = page.locator('#message-6888888888888888889')
  const video = await sent.locator('video').elementHandle()
  await sent.locator('.reactBtn').click()
  await page.click('#reactionMenu [title=Wow]')
  await sent.locator('.reactionChip[aria-pressed=true]').waitFor()
  assert.ok(await video.evaluate((n) => n.isConnected))
})

test('saved session opens Chats automatically and manual logout returns to a clean sign-in', async (t) => {
  let record = { token: 'synthetic-token', mid: 'uself', data: {} }
  let ended = false
  const page = await ui(t, async () => assert.fail('password requested'), true, undefined, undefined, {
    vault: async (action, value) => {
      if (action === 'load') return record
      record = action === 'save' ? value : null
    },
    tokenLogin: async ({ accessToken }) => {
      assert.equal(accessToken, record.token)
      const client = await fixtureLogin({ onPincodeRequest: () => {} })
      client.base.authToken = accessToken
      client.base.auth.logoutZ = async () => {
        ended = true
      }
      return client
    },
  })
  await page.locator('.room b', { hasText: 'Mika Tanaka' }).waitFor()
  assert.equal(await page.isVisible('#signin'), false)
  assert.equal(await page.locator('.row').count(), 0)
  await page.click('nav .settingsBtn')
  await page.click('#logoutBtn')
  await page.waitForSelector('#email:visible')
  assert.ok(ended)
  assert.equal(record, null)
  assert.equal(await page.inputValue('#password'), '')
})

test('quoted replies, drafts, link previews, combined group icons and custom reactions', async (t) => {
  const sent = [],
    opened = []
  let enabled = false
  const page = await ui(
    t,
    async (opts) => {
      const client = await fixtureLogin(opts)
      const { talk, relation } = client.base
      const messages = await talk.getRecentMessagesV2({ messageBoxId: 'u1' })
      const msg = messages.at(-1)
      msg.id = '6977777777777777777'
      msg.text = 'Read https://example.org/trail-map.'
      msg.reactions = ['NICE', 'NICE', '❤️', '👌', { 1: '5ac1bfd5040ab15980c9b435', 2: '011' }].map(
        (v, i) => ({
          fromUserMid: 'u' + i,
          reactionType: i < 2 ? { predefinedReactionType: v } : { 2: v },
        }),
      )
      const send = talk.sendMessage
      talk.sendMessage = async (opts) => {
        sent.push(opts)
        return send(opts)
      }
      talk.getChats = async () => ({
        chats: [
          {
            chatMid: 'c2',
            chatName: 'Weekend plans',
            extra: { groupExtra: { memberMids: { uself: 0, u1: 1, u3: 2 } } },
          },
        ],
      })
      const profiles = relation.getContactsV3
      relation.getContactsV3 = async (opts) => {
        const data = await profiles(opts)
        for (const p of data.responses) p.targetProfileDetail.picturePath = '/p/' + p.targetUserMid
        return data
      }
      return client
    },
    true,
    undefined,
    undefined,
    {
      launchUrl: (href) => opened.push(href),
      startupSetting: async (value) => {
        if (value !== undefined) enabled = value
        return enabled
      },
    },
  )
  await page.route('https://profile.line-scdn.net/**', (route) =>
    route.fulfill({ path: 'ui/line.png', contentType: 'image/png' }),
  )
  await page.route('https://stickershop.line-scdn.net/**', (route) =>
    route.fulfill({ path: 'samples/bars.png', contentType: 'image/png' }),
  )
  await signIn(page)
  await page.waitForSelector('.linkCard')
  assert.equal(await page.locator('.combined img').count(), 2)
  assert.equal(await page.locator('.reactionChip').count(), 4)
  assert.equal(await page.locator('.reactionChip img').count(), 1)
  assert.equal(opened.length, 0)
  await page.click('.url')
  await page.waitForTimeout(120)
  assert.deepEqual(opened, ['https://example.org/trail-map'])
  await page.locator('.linkCard').click({ button: 'right' })
  await page.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.fill('#text', 'I will join')
  await page.locator('.room b', { hasText: 'Alex Chen' }).click()
  await page.locator('.room b', { hasText: 'Mika' }).click()
  await page.waitForSelector('#reply:visible')
  assert.equal(await page.inputValue('#text'), 'I will join')
  await page.click('#sendBtn')
  await page.waitForSelector('.quoted')
  assert.equal(sent[0].relatedMessageId, '6977777777777777777')
  assert.ok(sent[0].e2ee)
  if (process.env.SHOTS) await page.screenshot({ path: 'test/desktop.png' })
  await page.click('nav .settingsBtn')
  await page.check('#autostart')
  await page.waitForSelector('#autostart:checked:enabled')
  assert.equal(enabled, true)
})

test('incoming typing is temporary, scoped to the sender, and leaves drafts and unread alone', async (t) => {
  let client
  const page = await ui(t, async (opts) => {
    client = await fixtureLogin(opts)
    const get = client.base.relation.getContactsV3
    client.base.relation.getContactsV3 = async (options) => {
      const result = await get(options)
      for (const row of result.responses) row.presence = { lastActiveTimestampMs: Date.now() - 301000 }
      return result
    }
    return client
  })
  await signIn(page)
  await page.waitForSelector('#presence:visible')
  assert.equal(await page.innerText('#presence'), 'Active 5m ago')
  await page.fill('#text', 'preserved')
  const emit = (param1, param2, param3) =>
    client.emit('event', { type: 'NOTIFIED_TYPING', param1, param2, param3 })
  emit('u1', '1')
  await page.waitForSelector('#presence.typing')
  emit('c2', 'u3', '1')
  await page.getByText('Alex Chen is typing…', { exact: true }).waitFor()
  assert.equal(await page.innerText('#presence'), 'Typing…')
  if (process.env.SHOTS) await page.screenshot({ path: 'test/typing.png' })
  emit('u1', '0')
  await page.waitForSelector('#presence:not(.typing)')
  assert.equal(await page.innerText('#presence'), 'Active 5m ago')
  assert.equal(await page.inputValue('#text'), 'preserved')
  assert.equal(await page.innerText('.unread'), '1')
  await page.waitForSelector('.typing', { state: 'detached' })
})
