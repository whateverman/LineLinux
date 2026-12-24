import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const icon = fileURLToPath(new URL('./ui/line.png', import.meta.url))
const helper = fileURLToPath(new URL('./notification-sender.js', import.meta.url))
let sender

function connect() {
  const child = spawn('/usr/bin/gjs', ['-m', helper, icon], { stdio: ['pipe', 'pipe', 'ignore'] })
  // The helper makes one synchronous call per line and replies in the same order.
  const pending = []
  const lines = createInterface({ input: child.stdout })
  function disconnect() {
    if (sender?.child === child) sender = undefined
    for (const request of pending.splice(0)) request.reject(Error('Notification sender closed'))
    child.kill()
  }
  child.on('error', disconnect)
  child.stdin.on('error', disconnect)
  lines.on('close', disconnect)
  lines.on('line', (line) => {
    const request = pending.shift()
    if (!request) return
    const id = Number(line)
    if (Number.isSafeInteger(id) && id > 0) request.resolve(id)
    else request.reject(Error('Desktop rejected notification'))
  })
  return {
    child,
    send(message) {
      const request = Promise.withResolvers()
      pending.push(request)
      const timer = setTimeout(disconnect, 7000)
      child.stdin.write(JSON.stringify(message) + '\n')
      return request.promise.finally(() => clearTimeout(timer))
    },
  }
}

export function closeNotifications() {
  sender?.child.stdin.end()
  sender = undefined
}

// The caller supplies a generic message type, never the contents of a chat.
export async function desktopAlert(title, body, replaceId = 0) {
  const summary =
    title
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .trim()
      .slice(0, 80) || 'LINE Linux'
  if (existsSync('/usr/bin/gjs')) {
    sender ??= connect()
    return sender.send({ title: summary, body, replaceId })
  }
  // Desktops without GJS can use a short-lived, non-app-linked sender.
  const { stdout } = await run(
    'notify-send',
    [
      '--print-id',
      '--app-name=LINE Linux',
      '--category=im.received',
      '--hint=string:sound-name:message-new-instant',
      '--icon=' + icon,
      '--expire-time=6000',
      '--',
      summary,
      body,
    ],
    { timeout: 5000 },
  )
  return Number(stdout)
}
