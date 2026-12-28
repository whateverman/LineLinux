import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function quote(path) {
  if (/[\r\n]/.test(path)) throw Error()
  return '"' + path.replaceAll('%', '%%').replace(/["$`\\]/g, (c) => '\\\\' + c) + '"'
}
export function autostart(config) {
  const path = join(config, 'autostart', 'org.linelinux.Desktop.desktop')
  return async (enabled) => {
    if (enabled === undefined)
      return access(path).then(
        () => true,
        () => false,
      )
    if (!enabled) return rm(path, { force: true })
    const command = [process.execPath, fileURLToPath(new URL('./main.js', import.meta.url))]
      .map(quote)
      .join(' ')
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(
      path,
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=LINE Linux',
        'Exec=' + command + ' --background',
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
  }
}
