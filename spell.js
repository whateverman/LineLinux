import { execFile } from 'node:child_process'

// Pass only bounded English words through stdin. No draft text in command lines,
// files or logs. Prefix queries with ^ so Aspell treats them as text, not commands.
export async function spell({ words, suggest }) {
  const single = suggest !== undefined
  const items = single ? [suggest] : words
  if (
    !Array.isArray(items) ||
    !items.length ||
    items.some((w) => typeof w !== 'string' || !/^[a-z]+(?:'[a-z]+)*$/i.test(w) || w.length > 64) ||
    items.join(' ').length > 5000
  )
    throw Error('Invalid words')

  const output = await new Promise((resolve, reject) => {
    const args = ['--lang=en_US', '--encoding=utf-8', '--mode=none', single ? '-a' : 'list']
    const child = execFile(
      '/usr/bin/aspell',
      args,
      { timeout: 2000, maxBuffer: 65536 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    child.stdin.on('error', reject)
    child.stdin.end((single ? '^' + suggest : items.join('\n')) + '\n')
  })
  if (!single) return output.split(/\s+/).filter(Boolean)
  const match = output.match(/^& [^:]+: (.+)$/m)
  return match ? match[1].split(', ').slice(0, 5) : []
}
