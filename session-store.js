import { execFile, spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MemoryStorage } from '@evex-dev/linejs/storage'
import { enums } from '@evex-dev/linejs-types'

// GApplication can exit when there is no tray. Keep the lock in the Node
// process through the final keyring and cache writes, even if the tray exits.
export function lockSession(dir) {
  const fd = openSync(join(dir, '.line-linux.lock'), 'a', 0o600)
  // flock locks the shared open file description. The kernel releases it
  // when Node exits, including after a crash. Never unlink a live lock file.
  const { status, error } = spawnSync('/usr/bin/flock', ['-n', '-E', '75', '3'], {
    stdio: ['ignore', 'ignore', 'inherit', fd],
  })
  if (!error && status === 0) return fd
  closeSync(fd)
  if (error) throw error
  if (status === 75) return
  throw Error('Could not lock the saved LINE session')
}

// No secrets in process arguments, environment, browser storage or logs.
export function keyring(action, value) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/python3',
      ['-I', fileURLToPath(new URL('./keyring.py', import.meta.url)), action],
      { timeout: 15000, maxBuffer: 256 * 1024 },
      (err, out) => {
        if (err) return reject(Error('Desktop keyring unavailable'))
        try {
          resolve(out ? JSON.parse(out) : null)
        } catch {
          reject(Error('Invalid saved session'))
        }
      },
    )
    child.stdin.on('error', () => reject(Error('Desktop keyring unavailable')))
    child.stdin.end(value ? JSON.stringify(value) : '')
  })
}

export function expired(error) {
  const code = error?.data?.code
  if (code == null) return false
  return [
    'NOT_AUTHORIZED_DEVICE',
    'NOT_AUTHORIZED_SESSION',
    'NOT_AVAILABLE_SESSION',
    'NOT_AUTHENTICATED',
    'AUTHENTICATION_FAILED',
  ].some((name) => code === name || code === enums.ErrorCode[name])
}

// LINEJS also caches contacts' public keys, group keys and a certificate
// indexed by email. Persist only the device's own keys and session state.
function keep(key, mid) {
  return (
    ['refreshToken', 'expire', 'reqseq'].includes(key) ||
    /^e2eeKeys:\d+$/.test(key) ||
    key === 'e2eeKeys:' + mid
  )
}
function selected(data, mid) {
  return Object.fromEntries(
    Object.entries(data).filter(([k, v]) => keep(k, mid) && ['string', 'number'].includes(typeof v)),
  )
}

export class SessionStorage extends MemoryStorage {
  constructor(saved) {
    super(saved ? selected(saved.data, saved.mid) : undefined)
  }
  async set(key, value) {
    await super.set(key, value)
    if (keep(key, this.mid)) this.changed?.()
  }
  snapshot(base) {
    const {
      authToken: token,
      profile: { mid },
    } = base
    if (!token || !mid) throw Error('Session unavailable')
    return { token, mid, data: selected(this.getAll(), mid), cacheKey: this.cacheKey }
  }
}
