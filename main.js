import { autostart } from './autostart.js'
import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { closeNotifications, desktopAlert } from './notifications.js'
import { keyring, lockSession } from './session-store.js'
import { startServer } from './server.js'

if (process.argv.includes('--version')) {
  const { default: pkg } = await import('./package.json', { with: { type: 'json' } })
  console.log(pkg.version)
  process.exit(0)
}

const browser =
  process.env.LINE_BROWSER ||
  ['/usr/bin/brave-browser', '/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium'].find(
    existsSync,
  )
if (!browser) throw Error('Set LINE_BROWSER to a Chromium-based browser executable')
const desktopId = 'brave-127.0.0.1__linelinux-Default.desktop'
const memo = process.argv.includes('--memo')
const background = process.argv.includes('--background') && !memo
const quitOnly = process.argv.includes('--quit')
let tray, child, app, profile
let closing = false
let hiding = false
let reopen = false

async function start() {
  // The keyring is shared even when launchers supply different XDG directories.
  if (!memo && lockSession(homedir()) === undefined) {
    console.warn('LINE Linux is already running.')
    closing = true
    tray?.stdin.end()
    return
  }
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  app = await startServer({
    notify: desktopAlert,
    launchUrl: (href) =>
      new Promise((resolve, reject) =>
        execFile('/usr/bin/xdg-open', [href], { timeout: 15000 }, (error) =>
          error ? reject(error) : resolve(),
        ),
      ),
    onUnread(count) {
      if (!closing && tray?.stdin.writable) tray.stdin.write('unread ' + count + '\n')
      // Ubuntu Dock otherwise falls back to counting old notification banners.
      if (!count) closeNotifications()
    },
    chats: !memo,
    vault: memo ? undefined : keyring,
    cacheDir: join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'line-linux'),
    startupSetting: memo ? undefined : autostart(config),
    themeFile: join(config, 'line-linux', 'theme'),
  })
  profile = await mkdtemp(join(tmpdir(), 'line-preview-'))
  // Set this before the first navigation, only in our throwaway app profile.
  await mkdir(join(profile, 'Default'), { mode: 0o700 })
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false } }),
    { flag: 'wx', mode: 0o600 },
  )
  if (/brave/i.test(browser)) {
    await writeFile(
      join(profile, 'Local State'),
      JSON.stringify({ brave: { p3a: { enabled: false, notice_acknowledged: true } } }),
      { flag: 'wx', mode: 0o600 },
    )
  }
}

let startup
async function show() {
  if (closing || quitOnly) return
  if (hiding) {
    reopen = true
    return
  }
  await (startup ??= start())
  if (closing || child) return
  child = spawn(
    browser,
    [
      '--app=' + app.openWindow(),
      '--window-size=1100,760',
      '--class=LineLinux',
      '--no-first-run',
      '--disable-extensions',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-background-mode',
      '--disable-sync',
      '--user-data-dir=' + profile,
    ],
    {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, CHROME_DESKTOP: desktopId },
    },
  )
  tray?.stdin.write('open\n')
  child.once('error', () => {
    console.error('Browser launch failed')
    quit()
  })
  child.once('exit', () => {
    child = undefined
    hiding = false
    app.windowClosed()
    if (closing) return
    if (!tray) return quit()
    tray.stdin.write('hidden\n')
    if (reopen) {
      reopen = false
      void show()
    }
  })
}
function hide() {
  if (!child?.pid || hiding) return
  hiding = true
  // The browser launcher can be a shell wrapper. Only signal our own
  // detached process group, which uses a separate temporary profile.
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

async function quit() {
  if (closing) return
  closing = true
  tray?.stdin.end()
  closeNotifications()
  const timeout = setTimeout(() => process.exit(1), 9000)
  const stopped = child?.pid ? new Promise((resolve) => child.once('exit', resolve)) : Promise.resolve()
  hide()
  await startup
  await Promise.allSettled([app?.close(), stopped])
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  clearTimeout(timeout)
  process.exit()
}

function startTray() {
  const local = (path) => fileURLToPath(new URL(path, import.meta.url))
  tray = spawn(
    '/usr/bin/gjs',
    [
      '-m',
      local('./tray.js'),
      local('./ui/line.png'),
      memo ? 'memo' : 'chats',
      quitOnly ? 'quit' : background ? 'background' : 'show',
      desktopId,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  // A missing indicator or a closing desktop session must not trap the window.
  tray.stdin.on('error', () => {})
  tray.on('error', () => console.warn('Tray unavailable. Closing the window will quit LINE Linux.'))
  createInterface({ input: tray.stdout }).on('line', (command) => {
    if (command === 'background') startup ??= start()
    if (command === 'show') void show()
    if (command === 'hide') hide()
    if (command === 'quit') void quit()
  })
  tray.once('close', (code) => {
    tray = undefined
    if (closing) return
    if (!startup) {
      // A successful secondary launch has already signalled the running app.
      if (code !== 0 && !quitOnly) void show()
    } else if (!child) void quit()
  })
}

process.on('SIGINT', quit)
process.on('SIGTERM', quit)
startTray()
