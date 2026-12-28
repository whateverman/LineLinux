// Build the preview locally. Opening a chat must not contact the linked host.
export function links(text) {
  const found = []
  for (const match of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"'`\u0000-\u001f]+/giu)) {
    let display = match[0].replace(/[.,!?;:。，！？、]+$/u, '')
    for (const [left, right] of [
      ['(', ')'],
      ['[', ']'],
      ['{', '}'],
    ]) {
      while (display.endsWith(right) && display.split(right).length > display.split(left).length)
        display = display.slice(0, -1)
    }
    try {
      const url = new URL(/^www\./i.test(display) ? 'https://' + display : display)
      if (
        url.username ||
        url.password ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.href.length > 4096
      )
        continue
      const last = url.pathname.split('/').filter(Boolean).at(-1)
      let title = last || url.hostname
      try {
        title = decodeURIComponent(title).replace(/[-_]+/g, ' ')
      } catch {}
      found.push({ start: match.index, display, href: url.href, host: url.host, title })
    } catch {}
  }
  return found
}
