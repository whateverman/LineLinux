import { links } from './ui/links.js'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Session, limit } from './line.js'
import { spell } from './spell.js'

const paths = new Map([
  ['/linelinux', ['ui/index.html', 'text/html']],
  ['/links.js', ['ui/links.js', 'text/javascript']],
  ['/reactions.js', ['ui/reactions.js', 'text/javascript']],
  ['/expressions.js', ['ui/expressions.js', 'text/javascript']],
  ['/app.js', ['ui/app.js', 'text/javascript']],
  ['/spelling.js', ['ui/spelling.js', 'text/javascript']],
  ['/line.png', ['ui/line.png', 'image/png']],
  ['/favicon.ico', ['ui/line.png', 'image/png']],
  ['/style.css', ['ui/style.css', 'text/css']],
  ['/check.txt', ['samples/check.txt', 'text/plain']],
  ['/bars.png', ['samples/bars.png', 'image/png']],
  ['/motion.mp4', ['samples/motion.mp4', 'video/mp4']],
])
const token = () => randomBytes(32).toString('hex')

export async function startServer({
  login,
  tokenLogin,
  cacheDir,
  startupSetting,
  launchUrl,
  vault,
  chats = false,
  notify,
  onUnread,
  themeFile,
} = {}) {
  const create = () => new Session({ login, tokenLogin, vault, chats, notify, onUnread, cacheDir })
  let session = create()
  let autostart = await startupSetting?.()
  const restore = () => {
    const target = session
    target.restore().catch(() => {
      target.error = 'Could not resume LINE. Reopen the app.'
    })
  }
  restore()
  let previous = ''
  let lastTestId = 0
  let resume
  let secret = token()
  let bootstrap = token()
  let origin
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; img-src 'self' blob: https://profile.line-scdn.net https://stickershop.line-scdn.net; media-src 'self' blob:",
    )
    const fail = (code) => res.writeHead(code).end()
    const json = (obj) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj))
    if ('http://' + req.headers.host !== origin) return fail(403)
    try {
      if (req.method === 'GET' && paths.has(req.url)) {
        const [path, type] = paths.get(req.url)
        let data = await readFile(new URL(path, import.meta.url))
        // Set the palette before the first paint, including the sign-in screen.
        if (req.url === '/linelinux' && themeFile) {
          const theme = await readFile(themeFile, 'utf8').catch(() => 'light')
          if (theme.trim() === 'dark')
            data = data.toString().replace('data-theme="light"', 'data-theme="dark"')
        }
        return res.writeHead(200, { 'Content-Type': type }).end(data)
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) return fail(403)
      if (req.url === '/open' && bootstrap && req.headers['x-session'] === bootstrap) {
        bootstrap = null
        return json({ secret, resume, autostart })
      }
      if (req.headers['x-session'] !== secret) return fail(403)
      const parts = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > (req.url === '/upload' ? limit + 1100000 : 32768)) return fail(413)
        parts.push(part)
      }
      const body = Buffer.concat(parts)
      if (req.url === '/upload') {
        const form = await new Response(body, {
          headers: { 'Content-Type': req.headers['content-type'] },
        }).formData()
        return json({
          key: await session.send(form.get('id'), {
            file: form.get('file'),
            preview: form.get('preview') || undefined,
            durationMs: Number(form.get('durationMs')),
            asFile: form.has('asFile'),
          }),
        })
      }
      const input = JSON.parse(body.toString() || '{}')
      const { id } = input
      switch (req.url) {
        case '/retry':
          if (session.phase !== 'paused') return fail(409)
          restore()
          return json({})
        case '/login':
          if (session.phase !== 'idle') return fail(409)
          if (!input.email || !input.password) return fail(400)
          session.start(input.email, input.password).catch(() => {
            session.error = 'Could not start the session. Reopen the app.'
          })
          return json({})
        case '/state': {
          if (session.mode === 'private' && !login) {
            const step = session.error
              ? session.error
              : session.pin
                ? 'Waiting for phone verification'
                : session.marker
                  ? 'Waiting for Keep Memo'
                  : session.target
                    ? 'Keep Memo paired'
                    : session.phase
            if (step !== previous) console.info('Private test · ' + step)
            previous = step
          }
          if (typeof input.active === 'boolean')
            session.setForeground(input.active ? id : null, input.focused)
          const state = session.state(id, input.revision)
          if (!state.unchanged) state.autostart = autostart
          if (session.mode === 'chats' && !login && !state.unchanged) {
            const step =
              state.error ||
              (state.syncing
                ? 'Syncing'
                : state.synced
                  ? 'Loaded ' +
                    state.rooms.filter((r) => r.friend).length +
                    ' contacts, ' +
                    state.rooms.filter((r) => r.joined).length +
                    ' groups, ' +
                    state.rooms.filter((r) => r.chat).length +
                    ' chats' +
                    (state.issues?.length ? ' · unavailable ' + state.issues.join(', ') : '')
                  : state.phase)
            if (previous !== step) console.info('LINE Linux · ' + step)
            previous = step
          }
          return json(state)
        }
        case '/spell':
          if (session.phase !== 'ready') return fail(403)
          return json(await spell(input))
        case '/view':
          if (
            session.phase !== 'ready' ||
            !session.rooms.has(id) ||
            typeof input.text !== 'string' ||
            input.text.length > 5000
          )
            return fail(400)
          session.setDraft(id, input.text, input.reply)
          if (input.deselect === true) {
            resume = { deselect: true }
            session.setForeground(null, session.focused)
          } else resume = { id, text: input.text, reply: input.reply }
          return json({})
        case '/autostart':
          if (!startupSetting || typeof input.enabled !== 'boolean') return fail(400)
          await startupSetting(input.enabled)
          autostart = input.enabled
          return json({})
        case '/theme':
          if (input.theme !== 'light' && input.theme !== 'dark') return fail(400)
          if (!themeFile) return fail(503)
          await mkdir(dirname(themeFile), { recursive: true, mode: 0o700 })
          await writeFile(themeFile, input.theme, { mode: 0o600 })
          return json({})
        case '/alerts':
          if (session.phase !== 'ready') return fail(403)
          if (input.test) {
            if (!notify) return fail(503)
            lastTestId = (await notify('LINE Linux', 'This is a test notification.', lastTestId)) || 0
          } else if (typeof input.enabled === 'boolean') {
            session.alerts = input.enabled
            session.revision++
          }
          return json({})
        case '/expression':
          return json({
            key: await session.send(id, {
              stickerId: input.stickerId,
              emojiId: input.emojiId,
              reply: input.reply,
            }),
          })
        case '/sync':
          if (session.mode === 'private' || session.phase !== 'ready') return fail(403)
          void session.list()
          return json({})
        case '/mute':
          await session.setMuted(id, input.muted)
          return json({})
        case '/link': {
          const item = session.rooms.get(id)?.messages.get(input.key)?.item
          if (!launchUrl || !item || !links(item.text).some((link) => link.href === input.href))
            return fail(400)
          await launchUrl(input.href)
          return json({})
        }
        case '/react':
          await session.react(id, input.key, input.type)
          return json({})
        case '/read':
          await session.markRead(id, input.key)
          return json({})
        case '/history':
          return json({ rows: await session.history(id) })
        case '/text':
          return json({ key: await session.send(id, { text: input.text, reply: input.reply }) })
        case '/download': {
          const file = await session.download(id, input.key)
          res.setHeader('X-Filename', encodeURIComponent(file.name.toWellFormed()))
          return res
            .writeHead(200, { 'Content-Type': 'application/octet-stream' })
            .end(Buffer.from(await file.arrayBuffer()))
        }
        case '/logout':
          if (!['ready', 'paused'].includes(session.phase)) return fail(409)
          try {
            await session.close(true)
          } catch {
            if (session.phase !== 'closed') return json({ blocked: true })
            resume = undefined
            session = create()
            return json({ remoteFailed: true })
          }
          resume = undefined
          session = create()
          return json({})
        default:
          return fail(404)
      }
    } catch {
      return fail(400)
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    url: origin + '/linelinux#' + bootstrap,
    openWindow() {
      bootstrap = token()
      return origin + '/linelinux#' + bootstrap
    },
    windowClosed() {
      // Drop both browser credentials, but retain the live LINE session.
      bootstrap = null
      secret = token()
      session.setForeground(null)
    },
    async close() {
      server.close()
      server.closeAllConnections()
      await session.close()
    },
  }
}
