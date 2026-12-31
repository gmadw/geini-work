// 语音模型运行时：ASR（语音转文字）、TTS（文字转语音）、本机录音与播放。
// 配置与协议判定在 core/voice.ts；这里只负责网络调用与操作系统交互。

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
} from '../core/voice.ts'

export { speechText, voiceStatus, voiceMissingText, VOICE_PRESETS, VOICE_PROVIDERS }

import { getLanguage, t } from '../core/i18n.ts'

function missingText(missing) {
  const sep = getLanguage() === 'en' ? ', ' : '、'
  return String(voiceMissingText({ missing }) || '').replace(/、/g, sep)
}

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
      throw new Error(t('语音识别未配置（缺少：{missing}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。', { missing: missingText(missing) }))
    }
    return
  }
  if (!resolved.tts.model) missing.push('ttsModel')
  if (!resolved.tts.voice) missing.push('ttsVoice')
  if (missing.length) {
    throw new Error(t('语音合成未配置（缺少：{missing}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。', { missing: missingText(missing) }))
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
export async function transcribeAudio(audio, { config, format = 'wav' }: any = {}) {
  const buffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio ?? [])
  if (!buffer.length) throw new Error(t('录音内容为空，无法识别'))
  const resolved = resolveVoice(config)
  ensureReady(resolved, 'asr')
  const inputFormat = normalizeFormat(format)
  const mime = mimeOf(inputFormat)
  const { model, protocol, baseUrl, apiKey } = resolved.asr
  const started = Date.now()
  if (protocol === 'dashscope') {
    const url = `${dashScopeApiRoot(baseUrl)}/services/aigc/multimodal-generation/generation`
    const parameters: any = { format: inputFormat }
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
      throw new Error(t('语音识别请求失败：{error}', { error: error.message }))
    }
    let json = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    if (!response.ok || (json && json.code && !json.output)) {
      const detail = json ? readJsonError(json, `HTTP ${response.status}`) : await readErrorBody(response)
      throw new Error(t('语音识别失败（{detail}）', { detail }))
    }
    const text = extractAssistantText(json?.output).trim()
    if (!text) throw new Error(t('语音识别没有返回文字'))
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
    throw new Error(t('语音识别请求失败：{error}', { error: error.message }))
  }
  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(t('语音识别失败（{detail}）', { detail }))
  }
  let json
  try {
    json = await response.json()
  } catch {
    throw new Error(t('语音识别返回的不是 JSON'))
  }
  const text = typeof json?.text === 'string' ? json.text.trim() : ''
  if (!text) throw new Error(json ? readJsonError(json, t('语音识别没有返回文字')) : t('语音识别没有返回文字'))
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
export async function synthesizeSpeech(text, { config, maxChars = 4000, format }: any = {}) {
  const spoken = speechText(text, { maxChars })
  if (!spoken) throw new Error(t('没有可朗读的文本'))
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
      throw new Error(t('语音合成请求失败：{error}', { error: error.message }))
    }
    let json = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    if (!response.ok || (json && json.code && !json.output)) {
      const detail = json ? readJsonError(json, `HTTP ${response.status}`) : await readErrorBody(response)
      throw new Error(t('语音合成失败（{detail}）', { detail }))
    }
    const audio = json?.output?.audio
    let bytes = null
    if (audio?.url) {
      let download
      try {
        download = await fetch(audio.url, { signal: timeoutSignal(90_000) })
      } catch (error) {
        throw new Error(t('下载合成音频失败：{error}', { error: error.message }))
      }
      if (!download.ok) throw new Error(t('下载合成音频失败（{detail}）', { detail: await readErrorBody(download) }))
      bytes = Buffer.from(await download.arrayBuffer())
    } else if (typeof audio?.data === 'string' && audio.data.trim()) {
      bytes = Buffer.from(audio.data, 'base64')
    } else {
      throw new Error(t('语音合成没有返回音频（output.audio 为空）'))
    }
    if (!bytes.length) throw new Error(t('语音合成返回了空音频'))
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
  const body: any = {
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
    throw new Error(t('语音合成请求失败：{error}', { error: error.message }))
  }
  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(t('语音合成失败（{detail}）', { detail }))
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
    throw new Error(t('语音合成失败（{detail}）', { detail: json ? readJsonError(json, t('返回了 JSON')) : t('返回了 JSON') }))
  }
  if (!bytes.length) throw new Error(t('语音合成返回了空音频'))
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

import { startMicRecording } from './voice-recorder.ts'
import { playAudioFile } from './voice-player.ts'

export { recorderSpec, recorderMissingMessage, startMicRecording } from './voice-recorder.ts'
export { stopPlayback, playerSpec, playerMissingMessage, parseMediaPlayerInfo, playAudioFile } from './voice-player.ts'

// 录音并识别：TUI / REPL 的 /mic 共用。
export async function recordAndTranscribe({ config, seconds, onStart }: any = {}) {
  const status = voiceStatus(config)
  if (!status.asrReady) {
    throw new Error(t('语音识别未配置（缺少：{missing}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。', { missing: missingText(status.missing.filter(key => key !== 'ttsModel' && key !== 'ttsVoice')) || '配置' }))
  }
  const recorder = startMicRecording({ seconds: seconds ?? status.recordSeconds ?? 10 })
  try {
    onStart?.(recorder)
    const audio = await recorder.done
    try {
      const buffer = await readFile(audio.file)
      const result = await transcribeAudio(buffer, { config, format: audio.format ?? 'wav' })
      return { ...result, bytes: buffer.length }
    } finally {
      await audio.cleanup?.()
    }
  } catch (error) {
    // 录音本身失败时 done 已经 reject；这里只透传
    throw error
  }
}

/**
 * 合成并播放一段文字（TUI / REPL 的 /read 与手动朗读）。
 * 返回 { stop, finished, text }；不等待播放结束。
 */
export async function speakTextAloud(text, { config }: any = {}) {
  const result = await synthesizeSpeech(text, { config, maxChars: 4000 })
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-tts-'))
  const file = path.join(dir, `speech.${result.format}`)
  await writeFile(file, result.audio)
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {})
  const playback = await playAudioFile(file, { format: result.format, cleanup })
  return { ...playback, text: result.text, format: result.format, model: result.model }
}
