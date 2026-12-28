import { Client } from '@evex-dev/linejs'
import { BaseClient } from '@evex-dev/linejs/base'
import { enums } from '@evex-dev/linejs-types'

function loginBase(init) {
  const base = new BaseClient(init)
  // LINEJS reports x-line-next-access via an event without updating
  // base.authToken. Capture rotations even during the first profile call.
  base.on('update:authtoken', (token) => {
    if (typeof token === 'string' && token) base.authToken = token
  })
  return base
}

export async function resumeLogin(credential, init) {
  const base = loginBase(init)
  await base.loginProcess.login({ authToken: credential })
  return new Client(base)
}

// LINEJS log events include raw credentials and key material. Only use known
// operation names to track progress. Never pass through messages or payloads.
export async function emailLogin({ email, password, pincode, onPincodeRequest }, init, progress) {
  const base = loginBase(init)
  let challenged = false
  const onPin = (pin) => {
    challenged = true
    onPincodeRequest(pin)
  }
  const onLog = ({ type, data }) => {
    if (!challenged) return
    if (type === 'response' && !data?.methodName) progress('reading phone verification')
    if (type !== 'request') return
    if (data.methodName === 'confirmE2EELogin') progress('confirming device encryption')
    if (data.methodName === 'loginZ') progress('opening the desktop session')
  }
  const onToken = () => progress('checking the session key')
  base.on('pincall', onPin)
  base.on('log', onLog)
  base.on('update:authtoken', onToken)
  try {
    await base.loginProcess.withPassword({ email, password, pincode, e2ee: true })
    progress('loading your profile')
    await base.loginProcess.ready()
    if (!base.profile?.mid) throw Error()
    return new Client(base)
  } finally {
    base.off('pincall', onPin)
    base.off('log', onLog)
    base.off('update:authtoken', onToken)
  }
}

export function loginFailure(stage, err) {
  const server = Object.entries(enums.ErrorCode).find(
    ([name, value]) => name === err?.data?.code || value === err?.data?.code,
  )?.[0]
  const known = [
    'NoE2EEKey',
    'E2EEKeyMismatch',
    'RegExpUnmatch',
    'NotAuthorized',
    'RequestError',
    'SyntaxError',
    'TypeError',
    'TimeoutError',
    'AbortError',
    'ECONNRESET',
    'ENOTFOUND',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
  ]
  const code =
    server || known.find((name) => name === err?.cause?.code || name === err?.name) || 'Unknown'
  let hint = 'Avoid repeated login attempts.'
  if (code === 'RegExpUnmatch') hint = 'LINEJS could not accept the email or password format.'
  if (code === 'EXCESSIVE_ACCESS' || code === 'ABUSE_BLOCK')
    hint = 'Stop here and check LINE on your phone.'
  if (code === 'NoE2EEKey' || code === 'E2EEKeyMismatch')
    hint = 'LINEJS could not verify the encryption keys. No keys were replaced.'
  return 'Sign-in stopped while ' + stage + ' (' + code + '). ' + hint
}
