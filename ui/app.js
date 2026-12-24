import { emojiProduct, packs, stickers } from './expressions.js'
import { setupSpelling } from './spelling.js'
// Suppress Chromium's menu throughout the app, including inputs and media.
// Chat buttons still handle the same event to open their own menu.
document.addEventListener('contextmenu', (event) => event.preventDefault(), true)
const $ = (id) => document.getElementById(id)
const el = (tag, cls = '', text = '') => {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  return svg
}
const clock = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const labels = {
  file: 'File',
  image: 'Photo',
  sticker: 'Sticker',
  video: 'Video',
  audio: 'Audio',
  unsupported: 'Unsupported message',
}
// Object URLs belong to rendered rows. Reuse the files across chat switches
// without retaining old DOM elements or writing decrypted media to storage.
const temporary = new Map()
const previews = new Map()
const pendingPreviews = new Map()
let previewBytes = 0
function previewFile(id, m) {
  const key = JSON.stringify([id, m.key])
  const hit = previews.get(key)
  if (hit) {
    previews.delete(key)
    previews.set(key, hit)
    return Promise.resolve(hit)
  }
  if (pendingPreviews.has(key)) return pendingPreviews.get(key)
  const pending = getFile(id, m)
    .then((file) => {
      previews.set(key, file)
      previewBytes += file.size
      while (previews.size > 100 || previewBytes > 64 * 1024 * 1024) {
        const [oldest, oldFile] = previews.entries().next().value
        previews.delete(oldest)
        previewBytes -= oldFile.size
      }
      return file
    })
    .finally(() => pendingPreviews.delete(key))
  pendingPreviews.set(key, pending)
  return pending
}
const sections = { chats: 'Chats', contacts: 'Contacts', groups: 'Groups' }
let view = 'chats'
const launchKey = location.hash.slice(1)
let secret = launchKey || sessionStorage.getItem('key')
let resume
let current = '',
  state,
  staged,
  busy = false,
  polling = false,
  version = -1,
  epoch = 0
history.replaceState(null, '', location.pathname)
async function request(path, data = {}) {
  const response = await fetch('/' + path, {
    method: 'POST',
    headers: { 'X-Session': secret },
    body: data instanceof FormData ? data : JSON.stringify(data),
    keepalive: path === 'view',
  })
  if (!response.ok) throw Error('Request failed')
  return path === 'download' ? response : response.json()
}
const checkDraft = setupSpelling($('text'), $('spellMarks'), $('spellMenu'), request)
function status(message = '', bad = false) {
  $('status').hidden = !message
  $('status').textContent = message
  $('status').className = bad ? 'bad' : ''
}
function photo(node, url) {
  if (!url) return
  const img = el('img')
  img.alt = ''
  img.loading = 'lazy'
  img.referrerPolicy = 'no-referrer'
  img.onerror = () => img.remove()
  img.src = url
  node.append(img)
}
function avatar(room) {
  const memo = room.memo
  const node = el(
    'div',
    'avatar ' + (memo ? 'memo' : 'tone' + (room.id.charCodeAt(room.id.length - 1) % 5)),
  )
  if (memo) node.append(icon('bookmark'))
  else if (room.id.startsWith('c')) node.append(icon('group'))
  else node.textContent = Array.from(room.name || '?')[0]
  if (!memo) photo(node, room.photo)
  return node
}
let historyReady = false
const reading = new Set()
let failedRead
async function markVisible() {
  const area = $('messages')
  const id = current
  if (
    !id ||
    !historyReady ||
    state?.phoneNotice ||
    reading.has(id) ||
    document.hidden ||
    !document.hasFocus() ||
    !$('query').hidden ||
    document.querySelector('dialog[open]') ||
    area.hidden ||
    area.scrollHeight - area.scrollTop - area.clientHeight > 90
  )
    return
  const room = state.rooms.find((r) => r.id === id)
  const last = room?.last
  if (!room?.unread || room.memo || !last || last.unavailable || last.key === failedRead) return
  const row = $('message-' + last.key)
  if (!row || row.getBoundingClientRect().top >= area.getBoundingClientRect().bottom) return
  reading.add(id)
  try {
    await request('read', { id, key: last.key })
    if (current === id) {
      version = -1
      await tick()
    }
  } catch {
    if (current === id) {
      failedRead = last.key
      status('Could not sync read status with LINE. Refresh the chat to retry.', true)
    }
  } finally {
    reading.delete(id)
    if (current === id && state.rooms.find((r) => r.id === id)?.last?.key !== last.key)
      void markVisible()
  }
}
window.addEventListener('focus', markVisible)
document.addEventListener('visibilitychange', markVisible)
const viewport = $('messages')
const timeline = $('timeline')
let followedTop = 0
function scrollDown() {
  viewport.classList.add('following')
  viewport.scrollTop = viewport.scrollHeight
  followedTop = viewport.scrollTop
}
// Remember the reader's intent before late media changes the scroll height.
viewport.addEventListener('scroll', () => {
  // A queued scroll from scrollDown can arrive after an image grows, before
  // ResizeObserver runs. Only leave the bottom when the reader moved up.
  if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4) {
    viewport.classList.add('following')
    followedTop = viewport.scrollTop
  } else if (viewport.scrollTop < followedTop) viewport.classList.remove('following')
  markVisible()
})
const layout = new ResizeObserver(() => {
  if (viewport.classList.contains('following') && !viewport.hidden) scrollDown()
})
layout.observe(timeline)
layout.observe(viewport)
$('viewer').addEventListener('close', markVisible)
function sidebar() {
  const directory = state.mode !== 'private'
  $('contacts').hidden = $('groups').hidden = $('syncbar').hidden = !directory
  for (const name of Object.keys(sections)) $(name).setAttribute('aria-pressed', String(name === view))
  $('sectionTitle').textContent = sections[view]
  $('filter').placeholder = 'Search ' + view
  const key = { chats: 'chat', contacts: 'friend', groups: 'joined' }[view]
  const query = $('filter').value.trim().toLocaleLowerCase()
  const rooms = state.rooms.filter((r) => r[key] && r.name.toLocaleLowerCase().includes(query))
  if (view !== 'chats') rooms.sort((a, b) => a.name.localeCompare(b.name))
  $('count').textContent = directory ? rooms.length : ''
  $('sync').disabled = !!state.syncing
  $('syncInfo').textContent = state.syncing
    ? 'Syncing…'
    : state.issues?.length
      ? 'Could not sync ' + state.issues.join(', ')
      : state.synced
        ? 'Synced ' + clock(state.synced)
        : ''
  $('syncInfo').className = state.issues?.length ? 'bad' : ''
  const list = document.createDocumentFragment()
  for (const r of rooms) {
    const button = el('button', 'room' + (r.id === current ? ' selected' : ''))
    const summary = el('div')
    const name = el('div', 'roomName')
    name.append(el('b', '', r.name))
    if (r.muted) {
      const muted = icon('muted-icon')
      muted.setAttribute('aria-label', 'Muted')
      name.append(muted)
    }
    summary.append(name)
    if (directory && !r.memo)
      button.oncontextmenu = (event) => {
        const menu = $('chatMenu')
        const toggle = $('toggleMute')
        toggle.replaceChildren(icon(r.muted ? 'bell-icon' : 'muted-icon'), r.muted ? 'Unmute' : 'Mute')
        toggle.onclick = () => {
          menu.hidePopover()
          changeMute(r)
        }
        menu.showPopover()
        const rect = button.getBoundingClientRect()
        menu.style.left = Math.min(event.clientX || rect.left, innerWidth - menu.offsetWidth - 6) + 'px'
        menu.style.top = Math.min(event.clientY || rect.top, innerHeight - menu.offsetHeight - 6) + 'px'
        toggle.focus()
      }
    const info = el('div', 'info')
    if (view === 'chats') {
      const preview = r.last?.text || labels[r.last?.kind] || ''
      const author = r.last?.author ? r.last.author + ' · ' : ''
      summary.append(el('small', '', author + preview))
      if (r.time) {
        const d = new Date(r.time)
        info.append(
          el(
            'time',
            '',
            d.toDateString() === new Date().toDateString()
              ? clock(r.time)
              : d.toLocaleDateString([], { month: 'short', day: 'numeric' }),
          ),
        )
      }
      const count = r.unread
      if (count) {
        const badge = el('span', 'unread', count > 99 ? '99+' : count)
        badge.title = count + ' unread'
        badge.setAttribute('aria-label', badge.title)
        if (count > 99) badge.classList.add('many')
        info.append(badge)
      }
    } else if (view === 'contacts' && r.status) summary.append(el('small', '', r.status))
    button.append(avatar(r), summary, info)
    button.onclick = () => select(r.id)
    list.append(button)
  }
  if (!rooms.length)
    list.append(
      el(
        'p',
        'emptyList',
        query
          ? 'No matches'
          : state.syncing
            ? 'Loading ' + view + '…'
            : state.marker
              ? 'Waiting for Keep Memo'
              : 'No ' + view + ' to display',
      ),
    )
  const top = $('rooms').scrollTop
  $('rooms').replaceChildren(list)
  $('rooms').scrollTop = top
}
function clearTimeline() {
  preload.disconnect()
  for (const url of temporary.values()) URL.revokeObjectURL(url)
  temporary.clear()
  timeline.replaceChildren()
  scrollDown()
}
function resetChat() {
  historyReady = false
  failedRead = undefined
  clearTimeline()
  $('query').value = ''
  $('query').hidden = true
  $('phoneNotice').hidden = true
  // Don't leave the previous chat's mute action live under the new title.
  $('muteChat').hidden = true
  $('text').value = ''
  checkDraft()
  stage(null)
  status()
}
let saveTimer
function saveView() {
  clearTimeout(saveTimer)
  if (current) void request('view', { id: current, text: $('text').value }).catch(() => {})
}
$('text').addEventListener('input', () => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveView, 200)
})
window.addEventListener('pagehide', saveView)
async function select(id, draft = '') {
  if (busy) return
  if (id === current) return refresh()
  current = id
  resetChat()
  $('text').value = draft
  checkDraft()
  saveView()
  version = -1
  sidebar()
  $('title').textContent = state.rooms.find((r) => r.id === id)?.name || ''
  $('empty').hidden = true
  $('messages').hidden = false
  status('Loading messages…')
  void tick() // Render previously loaded history while checking for newer messages.
  await refresh()
  if (current === id) await tick()
}
async function refresh() {
  if (!current || busy) return
  const id = current
  try {
    const { rows } = await request('history', { id })
    if (id === current) {
      const room = state.rooms.find((r) => r.id === id)
      historyReady = rows.length > 0 || !room?.unread
      failedRead = undefined
      version = -1
      status(
        rows.length || (room?.unread && id.startsWith('u') && !room.last)
          ? ''
          : 'LINE returned no recent history for this chat. Use Refresh to try again.',
      )
    }
  } catch {
    if (id === current) status('History unavailable. New messages can still appear here.', true)
  }
}
async function getFile(id, m) {
  const res = await request('download', { id, key: m.key })
  const name = decodeURIComponent(res.headers.get('X-Filename')).split(/[\\/]/).pop() || m.kind
  const type =
    { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mp4' }[m.kind] || 'application/octet-stream'
  return new File([await res.blob()], name, { type })
}
const preload = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue
      preload.unobserve(target)
      target.loadPreview()
    }
  },
  { root: viewport, rootMargin: '240px 0px' },
)
function attachment(m) {
  const box = el('div', 'media')
  const button = el('button')
  const label = el('span', '', m.name || labels[m.kind])
  button.append(icon('file'), label, icon('down'))
  box.append(button)
  const id = current
  const preview = m.kind === 'image' || m.kind === 'video'
  let cached
  async function load() {
    if (!cached)
      cached = (preview ? previewFile(id, m) : getFile(id, m))
        .then((file) => {
          if (id !== current || !box.isConnected) return
          if (m.kind !== 'image') box.classList.remove('pending')
          const url = URL.createObjectURL(file)
          temporary.set(m.key, url)
          label.textContent = file.name + ' · ' + Math.ceil(file.size / 1024) + ' KB'
          if (m.kind === 'image') {
            const img = el('img')
            img.alt = file.name
            img.onclick = () => {
              $('viewer').querySelector('img').src = url
              $('viewer').showModal()
            }
            // Replace the placeholder only once the image has dimensions.
            // An empty frame here can clamp scrollTop and look like a scroll up.
            img.onload = img.onerror = () => {
              if (!box.isConnected) return
              box.classList.remove('pending')
              box.prepend(img)
            }
            img.src = url
          } else if (m.kind === 'video') {
            const video = el('video')
            video.controls = true
            video.preload = 'metadata'
            video.src = url
            box.prepend(video)
          }
          return { url, name: file.name }
        })
        .catch(() => {
          cached = null
          box.classList.remove('pending')
          label.textContent = 'Download unavailable · Retry'
        })
    return cached
  }
  button.onclick = async () => {
    const data = await load()
    if (data) {
      const a = el('a')
      a.href = data.url
      a.download = data.name
      a.click()
    }
  }
  if (preview && m.size <= 25 * 1024 * 1024) {
    box.classList.add('pending')
    box.loadPreview = load
    preload.observe(box)
  }
  return box
}
function removeRow(node) {
  const media = node.querySelector('.media')
  if (media) preload.unobserve(media)
  const key = node.id.slice(8)
  if (temporary.has(key)) {
    URL.revokeObjectURL(temporary.get(key))
    temporary.delete(key)
  }
  node.remove()
}
async function changeMute(room) {
  if ($('muteChat').disabled) return
  $('muteChat').disabled = true
  const failure = 'LINE didn’t confirm the notification change. Sync and try again.'
  if ($('status').textContent === failure) status()
  try {
    await request('mute', { id: room.id, muted: !room.muted })
    await tick()
  } catch {
    status(failure, true)
  } finally {
    $('muteChat').disabled = false
  }
}
function conversation() {
  const room = state.rooms.find((r) => r.id === current)
  const header = $('chatPhoto')
  if (room && header.dataset.key !== room.id + (room.photo || '')) {
    header.dataset.key = room.id + (room.photo || '')
    header.replaceChildren(avatar(room))
  }
  header.hidden = !room
  $('title').textContent = room?.name || (state.marker ? 'Keep Memo' : 'Chats')
  $('pair').hidden = !state.marker
  $('marker').textContent = state.marker || ''
  for (const id of ['find', 'refresh', 'compose', 'messages']) $(id).hidden = !room
  const mute = $('muteChat')
  mute.hidden = !room || room.memo || state.mode !== 'chats'
  if (!mute.hidden) {
    mute.title = room.muted ? 'Unmute chat' : 'Mute chat'
    mute.setAttribute('aria-label', mute.title)
    mute.replaceChildren(icon(room.muted ? 'muted-icon' : 'bell-icon'))
    mute.onclick = () => changeMute(room)
  }
  $('empty').hidden = !!room || !!state.marker
  if (!room) return
  $('phoneNotice').hidden = !state.phoneNotice
  if (state.phoneNotice) {
    const date = room.time
      ? new Date(room.time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
      : ''
    $('noticeCount').textContent = [room.unread ? room.unread + ' unread' : 'No unread messages', date]
      .filter(Boolean)
      .join(' · ')
  }
  const area = timeline
  const bottom = viewport.classList.contains('following')
  const filter = $('query').value.toLowerCase()
  let day = ''
  const keep = new Set()
  let cursor = area.firstElementChild
  function place(node) {
    if (cursor !== node) area.insertBefore(node, cursor)
    cursor = node.nextElementSibling
  }
  for (const m of state.messages) {
    if (filter && !(m.text + ' ' + m.name + ' ' + labels[m.kind]).toLowerCase().includes(filter))
      continue
    const stamp = new Date(m.time).toDateString()
    if (day !== stamp) {
      const key = 'day-' + stamp
      day = stamp
      keep.add(key)
      if (!$(key)) {
        const date = el('div', 'day', stamp === new Date().toDateString() ? 'Today' : stamp)
        date.id = key
        place(date)
      } else place($(key))
    }
    const key = 'message-' + m.key
    keep.add(key)
    const previous = $(key)
    const signature = JSON.stringify([m.text, m.author, m.kind, m.photo, m.sticker, m.emoji, room.photo])
    if (previous && previous.signature !== signature) {
      if (cursor === previous) cursor = previous.nextElementSibling
      removeRow(previous)
    }
    const read =
      m.mine && !room.memo && m.readCount > 0
        ? room.id.startsWith('c')
          ? 'Read ' + m.readCount
          : 'Read'
        : ''
    if ($(key)) {
      // Updating a receipt must not restart a video or reload an attachment.
      const receipt = $(key).querySelector('.receipt')
      if (receipt && receipt.textContent !== read) receipt.textContent = read
      place($(key))
      continue
    }
    const row = el('div', 'row' + (m.mine ? ' mine' : ''))
    row.id = key
    row.signature = signature
    if (!m.mine) row.append(avatar(m.author ? { id: m.sender, name: m.author, photo: m.photo } : room))
    const content =
      m.kind === 'sticker' && m.sticker
        ? stickerImage(m.sticker, true)
        : ['text', 'unsupported', 'sticker'].includes(m.kind)
          ? textBubble(m)
          : attachment(m)
    if (m.author) {
      const group = el('div', 'groupMessage')
      group.append(el('b', '', m.author), content)
      row.append(group)
    } else row.append(content)
    const time = el('time', '', clock(m.time))
    if (m.mine && !room.memo) {
      const details = el('div', 'messageMeta')
      details.append(el('span', 'receipt', read), time)
      row.append(details)
    } else row.append(time)
    place(row)
  }
  for (const node of [...area.children]) if (!keep.has(node.id)) removeRow(node)
  if (bottom) scrollDown()
  markVisible()
}
async function tick() {
  if (polling) return
  polling = true
  const id = current,
    generation = epoch
  try {
    const area = $('messages')
    const active =
      !!id &&
      historyReady &&
      document.hasFocus() &&
      !document.hidden &&
      $('query').hidden &&
      !document.querySelector('dialog[open]') &&
      area.scrollHeight - area.scrollTop - area.clientHeight < 90
    const next = await request('state', { id, revision: version, active })
    if (generation !== epoch || id !== current) return
    if (next.unchanged) return
    state = next
    const ready = state.phase === 'ready'
    $('signin').hidden = ready
    $('desktop').hidden = !ready
    $('accountSettings').hidden = !ready
    if (!ready) {
      $('verification').hidden = !state.pin
      $('credentials').hidden = !!state.pin
      $('pin').textContent = state.pin || ''
      $('credentials').querySelector('button').textContent =
        state.phase === 'login' ? 'Logging in…' : 'Log in'
      $('error').textContent = state.error || ''
      for (const node of $('credentials').elements) node.disabled = state.phase !== 'idle'
      return
    }
    if ($('profile').dataset.key !== state.profile + state.profilePhoto) {
      $('profile').dataset.key = state.profile + state.profilePhoto
      $('profile').textContent = Array.from(state.profile || '?')[0]
      $('profile').title = state.profile
      photo($('profile'), state.profilePhoto)
    }
    $('menuAlerts').classList.toggle('muted', !state.alerts)
    if (!$('notificationSettings').open) $('alertsEnabled').checked = state.alerts
    $('mode').textContent = state.mode === 'private' ? 'Keep Memo only' : 'Live'
    $('check').hidden = state.mode !== 'private' || !!state.marker

    if (current && !state.rooms.some((r) => r.id === current) && !state.syncing) {
      current = ''
      resetChat()
    }
    if (state.revision !== version) {
      version = state.revision
      sidebar()
      conversation()
    }
    if (!current && state.rooms.length && !state.syncing) {
      const saved = resume
      resume = undefined
      if (saved && state.rooms.some((room) => room.id === saved.id)) void select(saved.id, saved.text)
      else if (state.mode !== 'chats') void select(state.rooms[0].id)
    }
  } catch {
    $('error').textContent = 'Session unavailable. Close this window and reopen the app.'
    status('Local connection lost. Reopen the app.', true)
  } finally {
    polling = false
  }
}
async function login() {
  const data = { email: $('email').value.trim(), password: $('password').value }
  $('password').value = ''
  for (const node of $('credentials').elements) node.disabled = true
  epoch++
  try {
    await request('login', data)
  } catch {
    $('error').textContent = 'Could not start login. Reopen the app.'
  }
  await tick()
}
function stage(file) {
  if (busy) return
  if (file && (!file.size || file.size > 25 * 1024 * 1024))
    return status('Select a nonempty file up to 25 MiB.', true)
  selection = null
  $('preview').hidden = true
  closePicker()
  staged = file
  $('staged').hidden = !file
  $('staged').querySelector('span').textContent = file?.name || ''
  $('asFile').checked = false
  $('text').disabled = !!file
  $('text').hidden = !!file
  if (!file) $('text').focus()
}
async function videoInfo(file, form) {
  const video = el('video')
  video.muted = true
  video.src = URL.createObjectURL(file)
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 8000)
      video.onloadeddata = () => {
        clearTimeout(timer)
        resolve()
      }
      video.onerror = () => {
        clearTimeout(timer)
        reject()
      }
    })
    const canvas = el('canvas')
    const scale = Math.min(1, 400 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = video.videoWidth * scale
    canvas.height = video.videoHeight * scale
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    const thumb = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))
    if (thumb) form.append('preview', thumb, 'preview.jpg')
    form.set('durationMs', String(Math.round(video.duration * 1000)))
  } finally {
    URL.revokeObjectURL(video.src)
  }
}
async function upload(file, asFile = false) {
  const form = new FormData()
  form.append('id', current)
  form.append('file', file)
  if (asFile) form.append('asFile', 'true')
  else if (file.type === 'video/mp4') await videoInfo(file, form)
  return request('upload', form)
}
function sending(value) {
  busy = value
  for (const node of $('compose').querySelectorAll('button,input,textarea')) node.disabled = value
  $('logoutBtn').disabled = value
}
async function send() {
  const text = $('text').value
  if (busy || !current || (!selection && !staged && !text.trim())) return
  closePicker()
  sending(true)
  status('Sending…')
  try {
    if (selection) await request('expression', { id: current, ...selection })
    else if (staged) await upload(staged, $('asFile').checked)
    else await request('text', { id: current, text })
    if (!staged && !selection) {
      $('text').value = ''
      checkDraft()
      saveView()
    }
    sending(false)
    stage(null)
    status()
    await tick()
    scrollDown()
  } catch {
    status(
      selection
        ? 'Send unconfirmed. This account may not have access to the selected pack. Refresh before retrying.'
        : 'Send unconfirmed. Refresh before retrying. For incompatible videos, try Send as file.',
      true,
    )
    sending(false)
  }
}
async function runCheck() {
  if (busy || state.mode !== 'private' || !current) return
  sending(true)
  const sent = []
  try {
    const text = 'LINE Linux · Keep Memo transfer check'
    status('Checking text…')
    sent.push({ ...(await request('text', { id: current, text })), text })
    for (const name of ['bars.png', 'motion.mp4', 'check.txt']) {
      status('Sending ' + name + '…')
      const blob = await (await fetch('/' + name)).blob()
      const file = new File([blob], name, { type: blob.type })
      sent.push({ ...(await upload(file)), file })
    }
    status('Checking the four messages against LINE history…')
    const { rows } = await request('history', { id: current })
    const { messages } = await request('state', { id: current })
    const result = []
    for (const { key, file, text } of sent) {
      const message = messages.find((m) => m.key === key)
      const fresh = rows.find((row) => row.key === key)
      let ok = !!fresh && !!message
      if (ok && file) {
        const actual = await getFile(current, message)
        const bytes = new Uint8Array(await actual.arrayBuffer())
        ok =
          actual.size === file.size &&
          new Uint8Array(await file.arrayBuffer()).every((x, i) => x === bytes[i])
      } else if (ok) ok = fresh.text === text
      result.push((file?.name || 'Text') + (ok ? ' ✓' : ' unverified'))
    }
    status(
      result.join('   ·   '),
      result.some((s) => s.includes('unverified')),
    )
  } catch {
    status(
      'Check interrupted after ' + sent.length + ' confirmed sends. Inspect Keep Memo before retrying.',
      true,
    )
  } finally {
    sending(false)
  }
}
const cdn = 'https://stickershop.line-scdn.net/'
function stickerImage(sticker, animate = false) {
  const img = el('img', 'sticker')
  const base = cdn + 'stickershop/v1/sticker/' + sticker.id + '/android/'
  img.alt = 'Sticker ' + sticker.id
  img.loading = 'lazy'
  img.onerror = () => {
    if (img.src.endsWith('sticker_animation.png')) img.src = base + 'sticker.png'
    else img.replaceWith(el('span', 'missing', 'Sticker ' + sticker.id))
  }
  img.src = base + (animate && sticker.animated ? 'sticker_animation.png' : 'sticker.png')
  return img
}
function lineImage(product, id, alt) {
  const img = el('img', 'lineEmoji')
  img.loading = 'lazy'
  img.alt = alt
  img.onerror = () => img.replaceWith(document.createTextNode(alt))
  img.src = cdn + 'sticonshop/v1/sticon/' + product + '/android/' + id + '.png'
  return img
}
function textBubble(m) {
  const bubble = el('div', 'bubble')
  const text = m.text || labels[m.kind]
  let start = 0
  for (const part of m.emoji || []) {
    bubble.append(
      text.slice(start, part.start),
      lineImage(part.product, part.id, text.slice(part.start, part.end)),
    )
    start = part.end
  }
  bubble.append(text.slice(start))
  return bubble
}

let selection
let tab = 'unicode'
const emojis = Array.from(
  '😀😃😄😁😆😅😂🤣😊😇🙂🙃😉😌😍🥰😘😋😜🤪😎🥳🤩🤔🤗🫡🤭😏😮😴😅😬😢😭🥹😤😡😱😳🥺🤯🤫😷😵😈🤖💩👻👍👎👌✌👏🙌🙏🤝💪👋🤞🫶❤🧡💛💚💙💜💔💕💯🔥✨🎉💫🌈🌻🌸☀🌙⭐🌊🍕🍔🍜☕🍻🍰🎂🎈🎁🏠🚗✈🚀🐶🐱🐻🐰🐼🐣📷💡✅❌❓❗',
)
function closePicker() {
  $('picker').hidden = true
  $('smile').setAttribute('aria-expanded', 'false')
}
function selectGraphic(payload, image) {
  stage(null)
  selection = payload
  $('text').hidden = true
  $('preview').hidden = false
  $('preview').querySelector('span').replaceChildren(image)
  $('sendBtn').focus()
}
function insertEmoji(emoji) {
  if (staged || selection) stage(null)
  const input = $('text')
  if (input.value.length + emoji.length - (input.selectionEnd - input.selectionStart) > input.maxLength)
    return
  input.setRangeText(emoji, input.selectionStart, input.selectionEnd, 'end')
  checkDraft()
  saveView()
  input.focus()
}
function showChoices() {
  const list = $('choices')
  list.replaceChildren()
  list.scrollTop = 0
  list.className = tab
  function option(content, label, select) {
    const button = el('button')
    button.title = label
    button.setAttribute('aria-label', label)
    button.append(content)
    button.onclick = select
    list.append(button)
  }
  if (tab === 'unicode') {
    for (const emoji of new Set(emojis)) option(emoji, emoji, () => insertEmoji(emoji))
  } else if (tab === 'line') {
    for (let n = 1; n <= 24; n++) {
      const id = String(n).padStart(3, '0')
      const image = () => lineImage(emojiProduct, id, 'Emoji ' + id)
      option(image(), 'LINE emoji ' + id, () => selectGraphic({ emojiId: id }, image()))
    }
  } else {
    const pack = packs.find((p) => p.id === $('pack').value)
    for (const s of pack ? stickers(pack) : state.recentStickers) {
      option(stickerImage(s), 'Sticker ' + s.id, () =>
        selectGraphic({ stickerId: s.id }, stickerImage(s, true)),
      )
    }
  }
}
function openPicker(which) {
  tab = which
  $('smile').setAttribute('aria-expanded', 'true')
  $('picker').hidden = false
  for (const id of ['line', 'unicode', 'sticker'])
    $(id + 'Tab').setAttribute('aria-selected', String(id === which))
  const select = $('pack')
  select.hidden = tab !== 'sticker'
  if (tab === 'sticker') {
    const saved = select.value
    select.replaceChildren(...packs.map((p) => new Option(p.name, p.id)))
    if (state.recentStickers.length) select.add(new Option('Recently sent', 'recent'))
    if ([...select.options].some((o) => o.value === saved)) select.value = saved
  }
  showChoices()
}
$('smile').onclick = () => ($('picker').hidden ? openPicker(tab) : closePicker())
$('pack').onchange = showChoices
for (const id of ['line', 'unicode', 'sticker']) $(id + 'Tab').onclick = () => openPicker(id)
$('closePicker').onclick = closePicker
$('discard').onclick = () => stage(null)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePicker()
})
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#picker,#smile')) closePicker()
})
const darkMode = $('darkMode')
darkMode.checked = document.documentElement.dataset.theme === 'dark'
darkMode.onclick = (event) => {
  if (darkMode.hasAttribute('aria-disabled')) event.preventDefault()
}
darkMode.onchange = async () => {
  const theme = darkMode.checked ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
  $('themeError').textContent = ''
  darkMode.setAttribute('aria-disabled', 'true')
  try {
    await request('theme', { theme })
  } catch {
    $('themeError').textContent = 'Couldn’t save this theme for next time.'
  } finally {
    darkMode.removeAttribute('aria-disabled')
  }
}
$('menuAlerts').onclick = () => {
  $('settings').hidePopover()
  $('alertResult').textContent = ''
  $('alertsEnabled').checked = state.alerts
  $('notificationSettings').showModal()
}
$('alertsEnabled').onchange = async () => {
  try {
    await request('alerts', { enabled: $('alertsEnabled').checked })
    await tick()
  } catch {
    $('alertsEnabled').checked = state.alerts
    $('alertResult').textContent = 'Unable to change desktop notifications.'
  }
}
$('testAlert').onclick = async () => {
  $('testAlert').disabled = true
  try {
    await request('alerts', { test: true })
    $('alertResult').textContent = 'Your desktop accepted the test notification.'
  } catch {
    $('alertResult').textContent = 'The desktop notification service did not accept the test.'
  } finally {
    $('testAlert').disabled = false
  }
}
$('notificationSettings').onclose = markVisible
$('credentials').onsubmit = (e) => {
  e.preventDefault()
  login()
}
$('logoutBtn').onclick = async () => {
  epoch++
  try {
    await request('logout')
  } catch {
    alert('Could not confirm remote logout. Check linked devices on your phone.')
  }
  location.reload()
}
$('filter').oninput = sidebar
$('find').onclick = () => {
  $('query').hidden = !$('query').hidden
  $('query').value = ''
  $('query').focus()
  $('query').oninput()
}
$('query').oninput = () => {
  clearTimeline()
  conversation()
}
$('sync').onclick = async () => {
  $('sync').disabled = true
  try {
    await request('sync')
    await tick()
  } catch {
    $('syncInfo').textContent = 'Sync failed. Try again.'
    $('sync').disabled = false
  }
}
for (const name of Object.keys(sections))
  $(name).onclick = () => {
    view = name
    $('rooms').scrollTop = 0
    $('filter').value = ''
    sidebar()
    $('filter').focus()
  }
$('syncNotices').onclick = async () => {
  $('syncNotices').disabled = true
  await refresh()
  await tick()
  $('syncNotices').disabled = false
}
$('refresh').onclick = refresh
$('sendBtn').onclick = send
$('viewer').querySelector('button').onclick = () => $('viewer').close()
$('check').onclick = () => {
  $('confirm').returnValue = ''
  $('confirm').showModal()
}
$('confirm').onclose = () => {
  if ($('confirm').returnValue === 'yes') runCheck()
}
$('text').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
$('text').onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault()
    stage(e.clipboardData.files[0])
  }
}
$('remove').onclick = () => stage(null)
for (const id of ['photo', 'attach'])
  $(id).onclick = () => {
    $('filepicker').accept = id === 'photo' ? 'image/*,video/mp4' : ''
    $('filepicker').click()
  }
$('filepicker').onchange = (e) => {
  stage(e.target.files[0])
  e.target.value = ''
}
document.ondragover = (e) => {
  e.preventDefault()
  $('compose').classList.add('drag')
}
document.ondragleave = () => $('compose').classList.remove('drag')
document.ondrop = (e) => {
  e.preventDefault()
  $('compose').classList.remove('drag')
  if (current) stage(e.dataTransfer.files[0])
}
window.addEventListener('blur', () => {
  if (current) void tick()
})
window.addEventListener('focus', () => {
  if (current) void tick()
})
try {
  if (launchKey) {
    const opened = await request('open')
    secret = opened.secret
    resume = opened.resume
    sessionStorage.setItem('key', secret)
  }
  await tick()
  setInterval(tick, 650)
} catch {
  $('error').textContent = 'Invalid session. Open the app with npm start.'
}
