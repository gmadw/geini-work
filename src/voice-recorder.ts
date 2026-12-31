// 本机录音：Windows MCI 脚本、Linux arecord/ffmpeg、macOS avfoundation 与安卓 Termux 录音。

import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { findOnPath, lastOutputLine, spawnCapture, waitForStableSize } from './voice-proc.ts'
import { t } from '../core/i18n.ts'

const WINDOWS_RECORD_SCRIPT = `param([string]$OutFile, [string]$StopFile, [int]$MaxMs = 10000)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace GeiniNative -Name Mci -MemberDefinition @"
[DllImport("winmm.dll", CharSet = CharSet.Unicode)]
public static extern int mciSendString(string command, System.Text.StringBuilder returnValue, int returnLength, System.IntPtr hwndCallback);
"@
function Invoke-Mci([string]$cmd) {
  $sb = New-Object System.Text.StringBuilder 256
  $r = [GeiniNative.Mci]::mciSendString($cmd, $sb, 256, [IntPtr]::Zero)
  if ($r -ne 0) { throw "mciSendString '$cmd' failed with code $r" }
  return $sb.ToString()
}
$opened = $false
try {
  Invoke-Mci "open new type waveaudio alias geini_mic" | Out-Null
  $opened = $true
  Invoke-Mci "set geini_mic time format ms bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2" | Out-Null
  Invoke-Mci "record geini_mic" | Out-Null
  $deadline = [DateTime]::UtcNow.AddMilliseconds($MaxMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $StopFile) { break }
    Start-Sleep -Milliseconds 50
  }
  Invoke-Mci "stop geini_mic" | Out-Null
  if (Test-Path -LiteralPath $OutFile) { Remove-Item -LiteralPath $OutFile -Force }
  $safe = $OutFile.Replace('"', '')
  Invoke-Mci ('save geini_mic "' + $safe + '"') | Out-Null
  Invoke-Mci "close geini_mic" | Out-Null
  $opened = $false
} catch {
  if ($opened) { try { [GeiniNative.Mci]::mciSendString("close geini_mic", $null, 0, [IntPtr]::Zero) | Out-Null } catch {} }
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`

export function recorderSpec({ platform = process.platform, seconds = 10, env = process.env, find = findOnPath }: any = {}) {
  const override = String(env?.GEINI_MIC_CMD ?? '').trim()
  if (override) {
    const parts = override.split(/\s+/).filter(Boolean)
    return {
      kind: 'command',
      format: 'wav',
      cmd: parts[0],
      args: outFile => parts.slice(1).map(part => part.replaceAll('{file}', outFile).replaceAll('{seconds}', String(seconds))),
      stop: 'signal',
      graceMs: 1500,
    }
  }
  if (platform === 'win32') {
    // 脚本文件单独落盘，避免 -Command 引号转义问题。
    return { kind: 'powershell', format: 'wav', script: WINDOWS_RECORD_SCRIPT, stop: 'file', graceMs: 2500 }
  }
  if (platform === 'darwin') {
    const ffmpeg = find('ffmpeg')
    if (ffmpeg) {
      return {
        kind: 'command',
        format: 'wav',
        cmd: ffmpeg,
        args: outFile => ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'avfoundation', '-i', ':0', '-t', String(seconds), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile],
        stop: 'signal',
        graceMs: 1500,
      }
    }
    return null
  }
  // 安卓 / Termux 没有 arecord 或可用的 pulse，录音由 Termux:API 的
  // termux-microphone-record 调系统 MediaRecorder 完成，输出 AAC（m4a）。
  // 命令先返回、录音在 Termux:API 侧异步进行，结束时需要再发 -q。
  const termux = find('termux-microphone-record')
  if (termux) {
    return {
      kind: 'termux',
      format: 'm4a',
      cmd: termux,
      args: outFile => ['-f', outFile, '-l', String(seconds), '-e', 'aac', '-r', '16000', '-c', '1'],
      stop: 'termux',
      graceMs: 1500,
    }
  }
  // 真正的安卓主机上没有桌面 Linux 的音频设备；没装 Termux:API 时直接报安卓指引，
  // 不要误选 ffmpeg -f pulse 让报错更难懂。
  if (platform === 'android') return null
  const arecord = find('arecord')
  if (arecord) {
    return {
      kind: 'command',
      format: 'wav',
      cmd: arecord,
      args: outFile => ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', '-d', String(seconds), outFile],
      stop: 'signal',
      graceMs: 1500,
    }
  }
  const ffmpeg = find('ffmpeg')
  if (ffmpeg) {
    return {
      kind: 'command',
      format: 'wav',
      cmd: ffmpeg,
      args: outFile => ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'pulse', '-i', 'default', '-t', String(seconds), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile],
      stop: 'signal',
      graceMs: 1500,
    }
  }
  return null
}

export function recorderMissingMessage(platform = process.platform) {
  if (platform === 'android') {
    return t('找不到安卓录音工具：请安装 Termux:API 应用和 termux-api 包（pkg install termux-api，提供 termux-microphone-record），并在系统设置中给 Termux:API 授予麦克风权限；也可用 GEINI_MIC_CMD 指定录音命令（{file}、{seconds} 占位）。')
  }
  return t('找不到录音工具：Windows 用系统自带录音，Linux 需要 arecord 或 ffmpeg，macOS 需要 ffmpeg；也可用 GEINI_MIC_CMD 指定录音命令（{file}、{seconds} 占位）。')
}

function termuxError(reason) {
  const detail = String(reason ?? '').trim().replace(/[。.!！]+$/, '') || t('未知错误')
  return new Error(t('安卓录音失败：{detail}。请确认已安装 Termux:API 应用和 termux-api 包（pkg install termux-api），并在系统设置中给 Termux:API 授予麦克风权限；也可用 GEINI_MIC_CMD 指定录音命令。', { detail }))
}

/**
 * 开始录音（默认 16 kHz 单声道 16-bit WAV；安卓 Termux 为 m4a），到秒数或调用 stop() 结束。
 * 返回 { done, stop, cancel }；done 解析为 { file, bytes, format, cleanup }。
 */
export function startMicRecording({ seconds, dir, platform = process.platform, env = process.env, find = findOnPath, spawnImpl = spawn }: any = {}) {
  const limitSeconds = Math.min(60, Math.max(1, Math.round(Number(seconds) || 10)))
  let stopRequested = false
  let cancelRequested = false
  let stopHandler = null
  const requestStop = () => {
    stopRequested = true
    stopHandler?.()
  }
  const done = (async () => {
    const work = await mkdtemp(path.join(dir ?? tmpdir(), 'geini-mic-'))
    const cleanup = () => rm(work, { recursive: true, force: true }).catch(() => {})
    const spec = recorderSpec({ platform, seconds: limitSeconds, env, find })
    if (!spec) {
      await cleanup()
      throw new Error(recorderMissingMessage(platform))
    }
    const outFile = path.join(work, spec.format === 'm4a' ? 'mic.m4a' : 'mic.wav')
    const stopFile = path.join(work, 'stop')
    if (spec.kind === 'termux') {
      const started: any = await spawnCapture(spec.cmd, spec.args(outFile), { spawnImpl, timeoutMs: 8000 })
      if (started.error || started.timedOut || started.code !== 0) {
        await cleanup()
        const reason = started.error
          ? t('启动录音工具失败：{detail}', { detail: started.error.message })
          : started.timedOut
            ? t('termux-microphone-record 8 秒内没有返回（Termux:API 可能未安装、被系统冻结或未授予麦克风权限）')
            : (lastOutputLine(started.output) || t('退出码 {code}', { code: started.code ?? '未知' }))
        throw termuxError(reason)
      }
      await new Promise<void>(resolve => {
        let timer = null
        const finish = () => {
          if (timer) clearTimeout(timer)
          stopHandler = null
          resolve()
        }
        stopHandler = finish
        if (stopRequested) finish()
        else timer = setTimeout(finish, limitSeconds * 1000)
      })
      const quit: any = await spawnCapture(spec.cmd, ['-q'], { spawnImpl, timeoutMs: 3000 })
      if (cancelRequested) {
        await cleanup()
        throw new Error(t('已取消录音'))
      }
      const bytes = await waitForStableSize(outFile, 3000)
      if (bytes <= 128) {
        const reason = lastOutputLine(quit.output) || lastOutputLine(started.output) || (quit.code ? t('退出码 {code}', { code: quit.code }) : t('没有录到声音'))
        await cleanup()
        throw termuxError(reason)
      }
      return { file: outFile, bytes, format: 'm4a', cleanup }
    }
    let cmd = spec.cmd
    let args = spec.args(outFile)
    if (spec.kind === 'powershell') {
      const scriptFile = path.join(work, 'record.ps1')
      await writeFile(scriptFile, spec.script, 'utf8')
      cmd = find('powershell') ?? find('pwsh') ?? 'powershell.exe'
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-OutFile', outFile, '-StopFile', stopFile, '-MaxMs', String(limitSeconds * 1000)]
    }
    const child = spawnImpl(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', chunk => {
      if (stderr.length < 4000) stderr += String(chunk)
    })
    const writeStop = () => {
      if (spec.stop === 'file') writeFile(stopFile, '1').catch(() => {})
      else {
        try {
          child.kill(platform === 'win32' ? undefined : 'SIGINT')
        } catch {
          // 进程可能已经退出
        }
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill()
            } catch {
              // 忽略
            }
          }
        }, spec.graceMs ?? 1500).unref?.()
      }
    }
    stopHandler = writeStop
    if (stopRequested) writeStop()
    const outcome: any = await new Promise(resolve => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          child.kill()
        } catch {
          // 忽略
        }
        resolve({ error: new Error(t('录音超时（{seconds} 秒仍未结束）', { seconds: limitSeconds + 8 })) })
      }, limitSeconds * 1000 + 8000)
      timer.unref?.()
      child.once('error', error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ error: new Error(t('启动录音工具失败：{detail}', { detail: error.message })) })
      })
      child.once('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ code, signal })
      })
    })
    if (cancelRequested) {
      await cleanup()
      throw new Error(t('已取消录音'))
    }
    if (outcome.error) {
      await cleanup()
      throw outcome.error
    }
    let bytes = 0
    try {
      const info = await readFile(outFile)
      bytes = info.length
    } catch {
      bytes = 0
    }
    if (bytes <= 128) {
      const reason = lastOutputLine(stderr) || (outcome.code ? t('退出码 {code}', { code: outcome.code }) : t('没有录到声音'))
      await cleanup()
      throw new Error(t('录音失败：{detail}', { detail: reason }))
    }
    return { file: outFile, bytes, format: 'wav', cleanup }
  })()
  return {
    done,
    stop: requestStop,
    cancel: () => {
      cancelRequested = true
      requestStop()
    },
  }
}
