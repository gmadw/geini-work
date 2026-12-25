import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export function clipboardCandidates(platform = process.platform) {
  if (platform === 'win32') return [{ command: 'clip', args: [] }]
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }]
  return [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  ]
}

function pipeToClipboard({ command, args }, text, spawnImpl) {
  return new Promise(resolve => {
    let settled = false
    const done = result => {
      if (settled) return
      settled = true
      resolve(result)
    }
    let child
    try {
      child = spawnImpl(command, args, { stdio: ['pipe', 'ignore', 'ignore'] })
    } catch (error) {
      done({ ok: false, reason: `${command}: ${error.message}` })
      return
    }
    child.on('error', error => done({ ok: false, reason: `${command}: ${error.message}` }))
    child.on('close', code =>
      code === 0 ? done({ ok: true, command }) : done({ ok: false, reason: `${command} exited with ${code}` }),
    )
    child.stdin?.on?.('error', () => {})
    child.stdin?.end?.(text)
  })
}

async function copyWithPowerShell(text, spawnImpl) {
  let dir = null
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'geini-clip-'))
    const file = path.join(dir, 'text.txt')
    await writeFile(file, text, 'utf8')
    const script = `Set-Clipboard -Value (Get-Content -LiteralPath '${file}' -Raw -Encoding UTF8)`
    return await pipeToClipboard(
      { command: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', script] },
      '',
      spawnImpl,
    )
  } catch (error) {
    return { ok: false, reason: `powershell: ${error.message}` }
  } finally {
    if (dir) {
      try {
        await rm(dir, { recursive: true, force: true })
      } catch {
      }
    }
  }
}

export async function copyToClipboard(text, { platform = process.platform, spawnImpl = spawn }: any = {}) {
  if (platform === 'win32') {
    const viaPowerShell: any = await copyWithPowerShell(text, spawnImpl)
    if (viaPowerShell.ok) return viaPowerShell
  }
  const candidates = clipboardCandidates(platform)
  const failures = []
  for (const candidate of candidates) {
    const result: any = await pipeToClipboard(candidate, text, spawnImpl)
    if (result.ok) return result
    failures.push(result.reason)
  }
  const tried = candidates.map(candidate => candidate.command).join(', ')
  return {
    ok: false,
    reason: `no clipboard tool worked (tried: ${tried})${failures.length ? `: ${failures.join('; ')}` : ''}`,
  }
}
