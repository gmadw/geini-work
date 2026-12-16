// 语音模型运行时：ASR（语音转文字）、TTS（文字转语音）、本机录音与播放。
// 配置与协议判定在 core/voice.js；这里只负责网络调用与操作系统交互。

import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  VOICE_PRESETS,
  VOICE_PROVIDERS,
  dashScopeApiRoot,
  mergeVoiceConfig,
  resolveVoice,
  speechText,
  voiceMissingText,
  voiceStatus,
} from '../core/voice.js'

export { speechText, voiceStatus, voiceMissingText, VOICE_PRESETS, VOICE_PROVIDERS }

const AUDIO_MIME = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
}

function mimeOf(format) {
  return AUDIO_MIME[String(format || 'wav').toLowerCase()] ?? 'application/octet-stream'
}

function normalizeFormat(format) {
  const value = String(format || 'wav').toLowerCase().replace(/^audio\//, '').replace('mpeg', 'mp3')
  return value === 'wave' ? 'wav' : value
}

function ensureReady(resolved, part) {
  const missing = []
  if (!resolved.baseUrl) missing.push('baseUrl')
  if (!resolved.apiKey) missing.push('apiKey')
  if (part === 'asr') {
    if (!resolved.asr.model) missing.push('asrModel')
    if (missing.length) {
      throw new Error(`语音识别未配置（缺少：${missing.join('、')}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。`)
    }
    return
  }
  if (!resolved.tts.model) missing.push('ttsModel')
  if (!resolved.tts.voice) missing.push('ttsVoice')
  if (missing.length) {
    throw new Error(`语音合成未配置（缺少：${missing.join('、')}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。`)
  }
}

function timeoutSignal(ms) {
  // Node 18+ 支持 AbortSignal.timeout；不可用时退回 undefined，不阻断请求。
  return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
}

async function readErrorBody(response) {
  let raw = ''
  try {
    raw = await response.text()
  } catch {
    return `HTTP ${response.status}`
  }
  const trimmed = raw.trim()
  if (!trimmed) return `HTTP ${response.status}`
  try {
    const json = JSON.parse(trimmed)
    const detail = json?.error?.message ?? json?.error ?? json?.message ?? json?.msg ?? json?.detail
    if (typeof detail === 'string' && detail.trim()) return `${response.status} ${detail.slice(0, 300)}`
  } catch {
    // 不是 JSON：退回截断后的原文
  }
  return `${response.status} ${trimmed.slice(0, 300)}`
}

function readJsonError(json, fallback) {
  const detail = json?.error?.message ?? json?.error ?? json?.message ?? json?.msg
  return typeof detail === 'string' && detail.trim() ? detail.slice(0, 300) : fallback
}

function extractAssistantText(output) {
  if (!output || typeof output !== 'object') return ''
  if (typeof output.text === 'string' && output.text.trim()) return output.text
  const content = output.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => (typeof part === 'string' ? part : part?.text ?? '')).join('')
  }
  if (Array.isArray(output.choices?.[0]?.message?.content)) {
    return output.choices[0].message.content.map(part => part?.text ?? '').join('')
  }
  if (typeof output.content === 'string') return output.content
  if (typeof output.result === 'string') return output.result
  return ''
}

/**
 * 调用语音识别模型：把一段音频转成文本。
 * @param {Buffer} audio
 * @param {{ config?: object, format?: string }} options
 * @returns {Promise<{ text: string, model: string, provider: string, protocol: string, ms: number }>}
 */
export async function transcribeAudio(audio, { config, format = 'wav' } = {}) {
  const buffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio ?? [])
  if (!buffer.length) throw new Error('录音内容为空，无法识别')
  const resolved = resolveVoice(config)
  ensureReady(resolved, 'asr')
  const inputFormat = normalizeFormat(format)
  const mime = mimeOf(inputFormat)
  const { model, protocol, baseUrl, apiKey } = resolved.asr
  const started = Date.now()
  if (protocol === 'dashscope') {
    const url = `${dashScopeApiRoot(baseUrl)}/services/aigc/multimodal-generation/generation`
    const parameters = { format: inputFormat }
    if (inputFormat === 'wav') parameters.sample_rate = '16000'
    const body = {
      model,
      input: {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: `data:${mime};base64,${buffer.toString('base64')}` } },
            ],
          },
        ],
      },
      parameters,
    }
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-dashscope-sse': 'disable',
        },
        body: JSON.stringify(body),
        signal: timeoutSignal(90_000),
      })
    } catch (error) {
      throw new Error(`语音识别请求失败：${error.message}`)
    }
    let json = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    if (!response.ok || (json && json.code && !json.output)) {
      const detail = json ? readJsonError(json, `HTTP ${response.status}`) : await readErrorBody(response)
      throw new Error(`语音识别失败（${detail}）`)
    }
    const text = extractAssistantText(json?.output).trim()
    if (!text) throw new Error('语音识别没有返回文字')
    return { text, model, provider: resolved.provider, protocol, ms: Date.now() - started }
  }
  // OpenAI 兼容：multipart/form-data，字段名 file + model。
  const url = `${baseUrl}/audio/transcriptions`
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: mime }), `audio.${inputFormat}`)
  form.append('model', model)
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
      signal: timeoutSignal(90_000),
    })
  } catch (error) {
    throw new Error(`语音识别请求失败：${error.message}`)
  }
  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(`语音识别失败（${detail}）`)
  }
  let json
  try {
    json = await response.json()
  } catch {
    throw new Error('语音识别返回的不是 JSON')
  }
  const text = typeof json?.text === 'string' ? json.text.trim() : ''
  if (!text) throw new Error(json ? readJsonError(json, '语音识别没有返回文字') : '语音识别没有返回文字')
  return { text, model, provider: resolved.provider, protocol, ms: Date.now() - started }
}

// 一些 TTS 服务（实测硅基流动 CosyVoice2）流式合成 WAV 时把 RIFF / data 块长度写成哨兵值
// （如 0xFFFFFFA6 / 0xFFFFFF00）。浏览器 <audio> 与 Windows SoundPlayer 会因此解码失败，
// 这里按实际字节数把两个长度字段修正后再交给播放端。非 RIFF 数据（如 MP3）原样返回。
export function repairWavHeader(bytes) {
  const buffer = Buffer.from(bytes)
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return buffer
  }
  const declaredRiff = buffer.readUInt32LE(4)
  if (declaredRiff === 0 || declaredRiff >= 0xffff0000 || declaredRiff > buffer.length - 8) {
    buffer.writeUInt32LE(buffer.length - 8, 4)
  }
  let offset = 12
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const declared = buffer.readUInt32LE(offset + 4)
    const available = buffer.length - offset - 8
    if (id === 'data') {
      if (declared === 0 || declared > available) buffer.writeUInt32LE(available, offset + 4)
      break
    }
    if (declared > available) break
    offset += 8 + declared + (declared % 2)
  }
  return buffer
}

/**
 * 调用语音合成模型：把一段文字合成为音频。
 * 文本会先经 speechText 去掉 Markdown 与代码块，再按 maxChars 截断。
 * @param {string} text
 * @param {{ config?: object, maxChars?: number, format?: string }} options
 * @returns {Promise<{ audio: Buffer, mime: string, format: string, text: string, model: string, provider: string, protocol: string, ms: number }>}
 */
export async function synthesizeSpeech(text, { config, maxChars = 4000, format } = {}) {
  const spoken = speechText(text, { maxChars })
  if (!spoken) throw new Error('没有可朗读的文本')
  const resolved = resolveVoice(config)
  ensureReady(resolved, 'tts')
  const outputFormat = normalizeFormat(format ?? resolved.tts.format ?? 'wav')
  const { model, voice, protocol, baseUrl, apiKey } = resolved.tts
  const started = Date.now()
  if (protocol === 'dashscope') {
    const url = `${dashScopeApiRoot(baseUrl)}/services/audio/tts/SpeechSynthesizer`
    const body = {
      model,
      input: { text: spoken, voice, format: outputFormat === 'mp3' ? 'mp3' : 'wav' },
    }
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: timeoutSignal(90_000),
      })
    } catch (error) {
      throw new Error(`语音合成请求失败：${error.message}`)
    }
    let json = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    if (!response.ok || (json && json.code && !json.output)) {
      const detail = json ? readJsonError(json, `HTTP ${response.status}`) : await readErrorBody(response)
      throw new Error(`语音合成失败（${detail}）`)
    }
    const audio = json?.output?.audio
    let bytes = null
    if (audio?.url) {
      let download
      try {
        download = await fetch(audio.url, { signal: timeoutSignal(90_000) })
      } catch (error) {
        throw new Error(`下载合成音频失败：${error.message}`)
      }
      if (!download.ok) throw new Error(`下载合成音频失败（${await readErrorBody(download)}）`)
      bytes = Buffer.from(await download.arrayBuffer())
    } else if (typeof audio?.data === 'string' && audio.data.trim()) {
      bytes = Buffer.from(audio.data, 'base64')
    } else {
      throw new Error('语音合成没有返回音频（output.audio 为空）')
    }
    if (!bytes.length) throw new Error('语音合成返回了空音频')
    const finalFormat = outputFormat === 'mp3' ? 'mp3' : 'wav'
    return {
      audio: finalFormat === 'wav' ? repairWavHeader(bytes) : bytes,
      mime: mimeOf(finalFormat),
      format: finalFormat,
      text: spoken,
      model,
      provider: resolved.provider,
      protocol,
      ms: Date.now() - started,
    }
  }
  // OpenAI 兼容：/audio/speech 直接回二进制音频。
  const url = `${baseUrl}/audio/speech`
  const body = {
    model,
    input: spoken,
    response_format: outputFormat === 'mp3' ? 'mp3' : 'wav',
  }
  if (voice) body.voice = voice
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: timeoutSignal(90_000),
    })
  } catch (error) {
    throw new Error(`语音合成请求失败：${error.message}`)
  }
  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(`语音合成失败（${detail}）`)
  }
  const contentType = String(response.headers.get('content-type') ?? '').toLowerCase()
  const bytes = Buffer.from(await response.arrayBuffer())
  if (contentType.includes('application/json')) {
    let json = null
    try {
      json = JSON.parse(bytes.toString('utf8'))
    } catch {
      json = null
    }
    throw new Error(`语音合成失败（${json ? readJsonError(json, '返回了 JSON') : '返回了 JSON'}）`)
  }
  if (!bytes.length) throw new Error('语音合成返回了空音频')
  const finalFormat = outputFormat === 'mp3' ? 'mp3' : 'wav'
  return {
    audio: finalFormat === 'wav' ? repairWavHeader(bytes) : bytes,
    mime: contentType.includes('audio/') ? contentType.split(';')[0].trim() : mimeOf(finalFormat),
    format: finalFormat,
    text: spoken,
    model,
    provider: resolved.provider,
    protocol,
    ms: Date.now() - started,
  }
}

// ——— 本机录音 ———

function findOnPath(name) {
  const pathEnv = process.env.PATH ?? process.env.Path ?? ''
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const full = path.join(dir, name + ext)
      try {
        if (statSync(full).isFile()) return full
      } catch {
        // 继续找
      }
    }
  }
  return null
}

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

function recorderSpec({ platform, outFile, stopFile, seconds }) {
  const override = String(process.env.GEINI_MIC_CMD ?? '').trim()
  if (override) {
    const args = override.split(/\s+/).filter(Boolean).map(part => part.replaceAll('{file}', outFile).replaceAll('{seconds}', String(seconds)))
    return { cmd: args[0], args: args.slice(1), shell: false, stop: 'signal', graceMs: 1500 }
  }
  if (platform === 'win32') {
    // 脚本文件单独落盘，避免 -Command 引号转义问题。
    return { script: WINDOWS_RECORD_SCRIPT, shell: 'powershell', stop: 'file', graceMs: 2500 }
  }
  if (platform === 'darwin') {
    const ffmpeg = findOnPath('ffmpeg')
    if (ffmpeg) {
      return {
        cmd: ffmpeg,
        args: ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'avfoundation', '-i', ':0', '-t', String(seconds), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile],
        stop: 'signal',
        graceMs: 1500,
      }
    }
    return null
  }
  const arecord = findOnPath('arecord')
  if (arecord) {
    return {
      cmd: arecord,
      args: ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', '-d', String(seconds), outFile],
      stop: 'signal',
      graceMs: 1500,
    }
  }
  const ffmpeg = findOnPath('ffmpeg')
  if (ffmpeg) {
    return {
      cmd: ffmpeg,
      args: ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'pulse', '-i', 'default', '-t', String(seconds), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile],
      stop: 'signal',
      graceMs: 1500,
    }
  }
  return null
}

/**
 * 开始录音（16 kHz 单声道 16-bit WAV），到秒数或调用 stop() 结束。
 * 返回 { done, stop, cancel }；done 解析为 { file, bytes, format, cleanup }。
 */
export function startMicRecording({ seconds, dir } = {}) {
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
    const outFile = path.join(work, 'mic.wav')
    const stopFile = path.join(work, 'stop')
    const spec = recorderSpec({ platform: process.platform, outFile, stopFile, seconds: limitSeconds })
    if (!spec) {
      await cleanup()
      throw new Error('找不到录音工具：Windows 用系统自带录音，Linux 需要 arecord 或 ffmpeg，macOS 需要 ffmpeg；也可用 GEINI_MIC_CMD 指定录音命令（{file}、{seconds} 占位）。')
    }
    let cmd = spec.cmd
    let args = spec.args
    if (spec.script) {
      const scriptFile = path.join(work, 'record.ps1')
      await writeFile(scriptFile, spec.script, 'utf8')
      cmd = findOnPath('powershell') ?? findOnPath('pwsh') ?? 'powershell.exe'
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-OutFile', outFile, '-StopFile', stopFile, '-MaxMs', String(limitSeconds * 1000)]
    }
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', chunk => {
      if (stderr.length < 4000) stderr += String(chunk)
    })
    const writeStop = () => {
      if (spec.stop === 'file') writeFile(stopFile, '1').catch(() => {})
      else {
        try {
          child.kill(process.platform === 'win32' ? undefined : 'SIGINT')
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
    const outcome = await new Promise(resolve => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          child.kill()
        } catch {
          // 忽略
        }
        resolve({ error: new Error(`录音超时（${limitSeconds + 8} 秒仍未结束）`) })
      }, limitSeconds * 1000 + 8000)
      timer.unref?.()
      child.once('error', error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ error: new Error(`启动录音工具失败：${error.message}`) })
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
      throw new Error('已取消录音')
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
      const reason = stderr.trim().split(/\r?\n/).pop() || (outcome.code ? `退出码 ${outcome.code}` : '没有录到声音')
      await cleanup()
      throw new Error(`录音失败：${reason}`)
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

// 录音并识别：TUI / REPL 的 /mic 共用。
export async function recordAndTranscribe({ config, seconds, onStart } = {}) {
  const status = voiceStatus(config)
  if (!status.asrReady) {
    throw new Error(`语音识别未配置（缺少：${voiceMissingText({ missing: status.missing.filter(key => key !== 'ttsModel' && key !== 'ttsVoice') }) || '配置'}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。`)
  }
  const recorder = startMicRecording({ seconds: seconds ?? status.recordSeconds ?? 10 })
  try {
    onStart?.(recorder)
    const audio = await recorder.done
    try {
      const buffer = await readFile(audio.file)
      const result = await transcribeAudio(buffer, { config, format: 'wav' })
      return { ...result, bytes: buffer.length }
    } finally {
      await audio.cleanup?.()
    }
  } catch (error) {
    // 录音本身失败时 done 已经 reject；这里只透传
    throw error
  }
}

// ——— 本机播放 ———

let currentPlayback = null

export function stopPlayback() {
  const active = currentPlayback
  if (!active) return
  currentPlayback = null
  try {
    active.child.kill()
  } catch {
    // 已退出
  }
  active.cleanup?.()
}

function playerSpec({ file, format, platform }) {
  const ext = String(format || path.extname(file).replace(/^\./, '') || 'wav').toLowerCase()
  if (platform === 'win32') {
    if (ext === 'wav') {
      const safe = file.replace(/'/g, "''")
      const script = `$p = New-Object System.Media.SoundPlayer -ArgumentList '${safe}'; $p.PlaySync()`
      return { cmd: findOnPath('powershell') ?? 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
    }
    const ffplay = findOnPath('ffplay')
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
    return { cmd: findOnPath('powershell') ?? 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
  }
  if (platform === 'darwin') return { cmd: 'afplay', args: [file] }
  if (ext === 'wav') {
    const player = findOnPath('paplay') ?? findOnPath('pw-play') ?? findOnPath('aplay')
    if (player) return { cmd: player, args: [file] }
  }
  const ffplay = findOnPath('ffplay')
  if (ffplay) return { cmd: ffplay, args: ['-nodisp', '-autoexit', '-loglevel', 'quiet', file] }
  return null
}

export function playAudioFile(file, { format, cleanup } = {}) {
  stopPlayback()
  const spec = playerSpec({ file, format: format ?? path.extname(file).replace(/^\./, ''), platform: process.platform })
  if (!spec) {
    cleanup?.()
    throw new Error('当前系统找不到可用的音频播放器（Linux 需要 paplay / aplay / ffplay；非 WAV 格式建议把 voice.format 设为 wav）。')
  }
  const child = spawn(spec.cmd, spec.args, { stdio: 'ignore', windowsHide: true })
  const entry = { child, cleanup }
  currentPlayback = entry
  const finished = new Promise(resolve => {
    const done = ok => {
      if (currentPlayback === entry) currentPlayback = null
      cleanup?.()
      resolve(ok)
    }
    child.once('error', () => done(false))
    child.once('close', code => done(code === 0))
  })
  return {
    finished,
    stop: () => {
      if (currentPlayback === entry) stopPlayback()
    },
  }
}

/**
 * 合成并播放一段文字（TUI / REPL 的 /read 与手动朗读）。
 * 返回 { stop, finished, text }；不等待播放结束。
 */
export async function speakTextAloud(text, { config } = {}) {
  const result = await synthesizeSpeech(text, { config, maxChars: 4000 })
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-tts-'))
  const file = path.join(dir, `speech.${result.format}`)
  await writeFile(file, result.audio)
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {})
  const playback = playAudioFile(file, { format: result.format, cleanup })
  return { ...playback, text: result.text, format: result.format, model: result.model }
}