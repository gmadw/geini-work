// 本机播放：Windows 声卡/WPF、macOS afplay、桌面 Linux 播放器与安卓 Termux 异步播放。

import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { findOnPath, lastOutputLine, spawnCapture } from './voice-proc.ts'
import { t } from '../core/i18n.ts'

// ——— 本机播放 ———

let currentPlayback = null

export function stopPlayback() {
  const active = currentPlayback
  if (!active) return
  currentPlayback = null
  if (typeof active.halt === 'function') {
    try {
      active.halt()
    } catch {
      // 已退出
    }
    return
  }
  try {
    active.child.kill()
  } catch {
    // 已退出
  }
  active.cleanup?.()
}

export function playerSpec({ file, format, platform = process.platform, env = process.env, find = findOnPath }: any = {}) {
  const ext = String(format || path.extname(file).replace(/^\./, '') || 'wav').toLowerCase()
  if (platform === 'win32') {
    if (ext === 'wav') {
      const safe = file.replace(/'/g, "''")
      const script = `$p = New-Object System.Media.SoundPlayer -ArgumentList '${safe}'; $p.PlaySync()`
      return { cmd: find('powershell') ?? 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
    }
    const ffplay = find('ffplay')
    if (ffplay) return { cmd: ffplay, args: ['-nodisp', '-autoexit', '-loglevel', 'quiet', file] }
    // 没装 ffplay 时退到 WPF MediaPlayer（Windows PowerShell 5.1 默认 STA，能播 mp3）。
    const safe = file.replace(/'/g, "''")
    const script = [
      'Add-Type -AssemblyName PresentationCore',
      `$p = New-Object System.Windows.Media.MediaPlayer`,
      `$p.Open([Uri]'${safe}')`,
      '$p.Play()',
      '$deadline = (Get-Date).AddSeconds(10)',
      'while (-not $p.NaturalDuration.HasTimeSpan -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 50 }',
      'if ($p.NaturalDuration.HasTimeSpan) {',
      '  $ms = $p.NaturalDuration.TimeSpan.TotalMilliseconds + 400',
      '  Start-Sleep -Milliseconds ([int]$ms)',
      '} else { Start-Sleep -Seconds 3 }',
    ].join('; ')
    return { cmd: find('powershell') ?? 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
  }
  if (platform === 'darwin') return { cmd: 'afplay', args: [file] }
  // Termux 上没有 pulse/alsa：交给 Termux:API 的系统 MediaPlayer 播放，
  // 命令先返回，实际播放与收尾要靠 -q/info/stop 控制。
  // 没装 Termux:API 应用时，termux-media-player 命令虽在 PATH 上但调用会挂起直到超时，
  // 所以 Termux/安卓先选 play-audio（装了就可用、子进程退出即可判完），失败再回退到 termux-media-player。
  const playAudio = find('play-audio')
  if (playAudio) return { cmd: playAudio, args: [file] }
  const termuxPlayer = find('termux-media-player')
  if (termuxPlayer) return { kind: 'termux', cmd: termuxPlayer, args: ['play', file] }
  // 安卓主机上桌面 Linux 的 paplay/aplay 没有可用声卡，不再误选。
  if (platform === 'android') return null
  if (ext === 'wav') {
    const player = find('paplay') ?? find('pw-play') ?? find('aplay')
    if (player) return { cmd: player, args: [file] }
  }
  const ffplay = find('ffplay')
  if (ffplay) return { cmd: ffplay, args: ['-nodisp', '-autoexit', '-loglevel', 'quiet', file] }
  return null
}

export function playerMissingMessage(platform = process.platform) {
  if (platform === 'android') {
    return t('找不到安卓音频播放器：请安装 Termux:API 应用和 termux-api 包（pkg install termux-api，提供 termux-media-player），或执行 pkg install play-audio 安装播放器。')
  }
  return t('当前系统找不到可用的音频播放器（Linux 需要 paplay / aplay / ffplay；非 WAV 格式建议把 voice.format 设为 wav）。')
}

function termuxPlaybackError(reason) {
  const detail = String(reason ?? '').trim().replace(/[。.!！]+$/, '') || t('未知错误')
  return new Error(t('安卓播放失败：{detail}。请确认已安装 Termux:API 应用和 termux-api 包（pkg install termux-api），并允许 Termux:API 在后台运行；也可执行 pkg install play-audio 作为替代播放器。', { detail }))
}

export function parseMediaPlayerInfo(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return 'unknown'
  if (/no track currently/i.test(raw)) return 'stopped'
  try {
    const json = JSON.parse(raw)
    if (json && typeof json === 'object') {
      if (json.isPlaying === true) return 'playing'
      if (json.isPlaying === false && !json.track) return 'stopped'
      const status = String(json.status ?? json.state ?? '').toLowerCase()
      if (status) return normalizePlayerState(status)
    }
  } catch {
    // 老版本输出纯文本状态
  }
  const match = raw.match(/Status:\s*([^\r\n]+)/i)
  return match ? normalizePlayerState(match[1].trim().toLowerCase()) : 'unknown'
}

function normalizePlayerState(state) {
  if (/play|start/.test(state)) return 'playing'
  if (/pause/.test(state)) return 'paused'
  if (/stop|complete|end|idle|none|no track/.test(state)) return 'stopped'
  return 'unknown'
}

function wavDurationMs(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return 0
  let offset = 12
  let byteRate = 0
  let dataSize = 0
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'fmt ' && offset + 16 <= buffer.length) byteRate = buffer.readUInt32LE(offset + 16)
    else if (id === 'data') {
      dataSize = Math.min(size, buffer.length - offset - 8)
      break
    }
    offset += 8 + size + (size % 2)
  }
  return byteRate > 0 && dataSize > 0 ? Math.round((dataSize / byteRate) * 1000) : 0
}

async function playbackTimeoutMs(file, format) {
  let size = 0
  try {
    size = (await stat(file)).size
  } catch {
    size = 0
  }
  let estimated = 0
  if (String(format).toLowerCase() === 'wav') {
    try {
      estimated = wavDurationMs(await readFile(file))
    } catch {
      estimated = 0
    }
  }
  if (!estimated && size > 0) {
    // 未知压缩格式按保守的 16 kbps 估算；info 轮询正常时不会等到这个上限。
    estimated = Math.round((size / 2000) * 1000)
  }
  return Math.min(30 * 60 * 1000, Math.max(15 * 1000, estimated + 12000))
}

// Termux 下 play-audio 与 termux-media-player 互为回退：首选失败时再试另一个。
// 只在这两个命令之间回退，桌面 Linux 的 paplay/ffplay 不参与。
function playerSpecs({ file, format, platform, env, find }) {
  const first = playerSpec({ file, format, platform, env, find })
  if (!first) return []
  const specs = [first]
  if (platform === 'win32' || platform === 'darwin') return specs
  const base = path.basename(first.cmd ?? '')
  if (base !== 'play-audio' && base !== 'termux-media-player') return specs
  const otherName = base === 'play-audio' ? 'termux-media-player' : 'play-audio'
  const other = playerSpec({
    file,
    format,
    platform,
    env,
    find: name => (name === otherName ? find(name) : null),
  })
  if (other) specs.push(other)
  return specs
}

async function startTermuxPlayback(spec, { file, format, spawnImpl }) {
  const started: any = await spawnCapture(spec.cmd, spec.args, { spawnImpl, timeoutMs: 8000 })
  if (started.error || started.timedOut || started.code !== 0) {
    const reason = started.error
      ? t('启动播放工具失败：{detail}', { detail: started.error.message })
      : started.timedOut
        ? t('termux-media-player 8 秒内没有返回（Termux:API 可能未安装、被系统冻结或没有后台运行权限）')
        : (lastOutputLine(started.output) || t('退出码 {code}', { code: started.code ?? '未知' }))
    throw termuxPlaybackError(reason)
  }
  let settled = false
  let resolveFinished
  const finished = new Promise(resolve => {
    resolveFinished = resolve
  })
  const done = ok => {
    if (settled) return
    settled = true
    if (currentPlayback === entry) currentPlayback = null
    resolveFinished(ok)
  }
  const halt = () => {
    if (settled) return
    try {
      const stopper = spawnImpl(spec.cmd, ['stop'], { stdio: 'ignore', windowsHide: true })
      stopper.once?.('error', () => {
        // Termux:API 不可达时 stop 发不出去，本地仍然结束等待
      })
    } catch {
      // 启动 stop 失败时本地仍然结束等待
    }
    done(false)
  }
  const entry = { halt }
  currentPlayback = entry
  const deadline = Date.now() + await playbackTimeoutMs(file, format)
  const poll = async () => {
    while (!settled) {
      await new Promise(resolve => setTimeout(resolve, 500))
      if (settled) break
      const info: any = await spawnCapture(spec.cmd, ['info'], { spawnImpl, timeoutMs: 4000 })
      if (settled) break
      if (!info.error && !info.timedOut && parseMediaPlayerInfo(info.output) === 'stopped') {
        done(true)
        break
      }
      if (Date.now() >= deadline) {
        halt()
        break
      }
    }
  }
  void poll()
  return {
    finished,
    stop: () => {
      if (currentPlayback === entry) stopPlayback()
    },
  }
}

// probeMs > 0 时先观察一小段时间：若命令立即失败（退出码非 0 / 启动失败），
// 抛错让上层回退到另一个播放器；仍在播放则返回句柄。
async function startCommandPlayback(spec, { spawnImpl, probeMs = 0 }) {
  let child
  try {
    child = spawnImpl(spec.cmd, spec.args, { stdio: 'ignore', windowsHide: true })
  } catch (error) {
    throw new Error(t('启动播放工具失败：{detail}', { detail: error.message }))
  }
  const entry = {
    child,
    halt: () => {
      try {
        child.kill()
      } catch {
        // 进程可能已经退出
      }
    },
  }
  currentPlayback = entry
  let settled = false
  let failure = null
  let resolveFinished
  const finished = new Promise(resolve => {
    resolveFinished = resolve
  })
  const done = ok => {
    if (settled) return
    settled = true
    if (currentPlayback === entry) currentPlayback = null
    resolveFinished(ok)
  }
  child.once('error', error => {
    failure = new Error(t('启动播放工具失败：{detail}', { detail: error.message }))
    done(false)
  })
  child.once('close', code => {
    if (code !== 0 && !failure) failure = new Error(t('播放失败：{command} 退出码 {code}', { command: spec.cmd, code: code ?? '未知' }))
    done(code === 0)
  })
  const handle = {
    finished,
    stop: () => {
      if (currentPlayback === entry) stopPlayback()
    },
  }
  if (probeMs <= 0) return handle
  const early = await new Promise(resolve => {
    let timer = setTimeout(() => resolve('running'), probeMs)
    finished.then(ok => {
      clearTimeout(timer)
      resolve(ok ? 'done' : 'failed')
    })
  })
  if (early === 'failed') {
    if (currentPlayback === entry) currentPlayback = null
    throw failure ?? new Error(t('播放失败'))
  }
  return handle
}

export async function playAudioFile(file, { format, cleanup, platform = process.platform, env = process.env, find = findOnPath, spawnImpl = spawn }: any = {}) {
  stopPlayback()
  // 回退时不能在第一个失败就删临时音频文件，所以清理推迟到最终结束或全部失败后。
  let cleaned = false
  const finish = () => {
    if (cleaned) return
    cleaned = true
    cleanup?.()
  }
  const resolvedFormat = format ?? path.extname(file).replace(/^\./, '')
  const specs = playerSpecs({ file, format: resolvedFormat, platform, env, find })
  if (!specs.length) {
    finish()
    throw new Error(playerMissingMessage(platform))
  }
  let failure = null
  for (let index = 0; index < specs.length; index++) {
    const spec = specs[index]
    const last = index === specs.length - 1
    try {
      const handle = spec.kind === 'termux'
        ? await startTermuxPlayback(spec, { file, format: resolvedFormat, spawnImpl })
        : await startCommandPlayback(spec, { spawnImpl, probeMs: last ? 0 : 600 })
      return {
        ...handle,
        finished: handle.finished.then(ok => {
          finish()
          return ok
        }),
      }
    } catch (error) {
      failure = error
    }
  }
  finish()
  throw failure
}
