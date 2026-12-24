// A transparent layer mirrors the native textarea, so editing, IME composition,
// selection, and undo stay in the browser's text control.
export function setupSpelling(input, marks, menu, request) {
  const ignored = new Set()
  let timer,
    revision = 0
  const syncScroll = () => {
    marks.style.width = input.clientWidth + 'px'
    marks.scrollTop = input.scrollTop
  }
  input.addEventListener('scroll', syncScroll)
  new ResizeObserver(syncScroll).observe(input)

  async function check(version) {
    const text = input.value
    // Skip links, email addresses, handles, mixed scripts, and identifiers.
    const tokens = text.matchAll(/(?:https?:\/\/|www\.)\S+|\S+@\S+|[@#]?[\p{L}\p{M}\p{N}_'’]+/giu)
    const words = []
    for (const { 0: value, index } of tokens) {
      const word = value.replaceAll('’', "'")
      if (
        word.length < 2 ||
        word.length > 64 ||
        !/^[a-z]+(?:'[a-z]+)*$/i.test(word) ||
        /^[A-Z]+$/.test(word) ||
        ignored.has(word.toLowerCase())
      )
        continue
      words.push({ word, index })
    }
    if (!words.length) return
    const unique = [...new Set(words.map((entry) => entry.word))]
    const errors = new Set(await request('spell', { words: unique }))
    if (version !== revision || text !== input.value) return
    const layer = document.createDocumentFragment()
    let offset = 0
    for (const { word, index } of words) {
      if (!errors.has(word)) continue
      const span = document.createElement('span')
      span.textContent = text.slice(index, index + word.length)
      span.dataset.start = index
      layer.append(text.slice(offset, index), span)
      offset = index + word.length
    }
    if (!offset) return
    layer.append(text.slice(offset) + '\u200b')
    marks.replaceChildren(layer)
    syncScroll()
  }
  function update() {
    const version = ++revision
    clearTimeout(timer)
    menu.hidePopover()
    marks.replaceChildren()
    if (input.value) timer = setTimeout(() => check(version).catch(() => {}), 250)
  }
  input.addEventListener('input', update)

  async function show(span, x, y) {
    const word = span.textContent.replaceAll('’', "'")
    const start = Number(span.dataset.start)
    const end = start + word.length
    const version = revision
    const options = await request('spell', { suggest: word }).catch(() => [])
    if (version !== revision || !span.isConnected || input.hidden || input.disabled) return
    input.focus()
    input.setSelectionRange(start, end)
    const label = document.createElement('small')
    label.textContent = options.length ? 'Spelling suggestions' : 'No suggestions'
    menu.replaceChildren(label)
    function option(title, action) {
      const button = document.createElement('button')
      button.textContent = title
      button.onclick = () => {
        menu.hidePopover()
        if (version !== revision || input.disabled) return
        input.focus()
        action()
      }
      menu.append(button)
      return button
    }
    for (const suggestion of options) {
      const button = option(suggestion, () => {
        input.setSelectionRange(start, end)
        // Keep the replacement in the native Ctrl+Z stack.
        if (!document.execCommand('insertText', false, suggestion)) {
          input.setRangeText(suggestion, start, end, 'end')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      })
      button.disabled = input.value.length - word.length + suggestion.length > input.maxLength
    }
    menu.append(document.createElement('hr'))
    option('Ignore word', () => {
      ignored.add(word.toLowerCase())
      input.setSelectionRange(end, end)
      update()
    })
    menu.showPopover()
    menu.style.left = Math.max(5, Math.min(x, innerWidth - menu.offsetWidth - 5)) + 'px'
    const top = y > menu.offsetHeight + 5 ? y - menu.offsetHeight - 5 : y + 24
    menu.style.top = Math.max(5, Math.min(top, innerHeight - menu.offsetHeight - 5)) + 'px'
    menu.querySelector('button:enabled').focus({ preventScroll: true })
  }
  input.oncontextmenu = ({ clientX: x, clientY: y }) => {
    for (const span of marks.children) {
      for (const rect of span.getClientRects()) {
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom + 3)
          return show(span, x, rect.top)
      }
    }
  }
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    for (const span of marks.children) {
      const start = Number(span.dataset.start)
      if (input.selectionStart < start || input.selectionStart > start + span.textContent.length)
        continue
      const rect = span.getBoundingClientRect()
      return show(span, rect.left, rect.top)
    }
  })
  menu.onkeydown = (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    const buttons = [...menu.querySelectorAll('button:enabled')]
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus()
  }
  return update
}
