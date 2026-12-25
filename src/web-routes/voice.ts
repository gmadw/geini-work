// Web 宿主 voice 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { mergeVoiceConfig } from '../../core/voice.ts'
import { saveConfig } from '../config.ts'
import { HttpError, readBytes, readJson, sendJson } from '../http-utils.ts'
import { VOICE_PRESETS, VOICE_PROVIDERS, synthesizeSpeech, transcribeAudio, voiceStatus } from '../voice.ts'
import path from 'node:path'

export function createVoiceRoutes(api) {
  const {
    MAX_VOICE_BYTES, config,
  } = api
  const voicePayload = () => ({
    ...voiceStatus(api.liveConfig),
    presets: VOICE_PRESETS,
    providers: VOICE_PROVIDERS,
  })
  return [
    {
      method: 'GET',
      path: '/api/voice',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, voicePayload())
        return
      },
    },
    {
      method: 'POST',
      path: '/api/voice/config',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const patch: any = {}
        const currentVoice = mergeVoiceConfig(api.liveConfig.voice)
        if (body.provider !== undefined) patch.provider = String(body.provider ?? '').trim()
        if (body.baseUrl !== undefined) patch.baseUrl = String(body.baseUrl ?? '').trim()
        // 密钥与服务端配置同一套约定：留空表示不改；换服务商又没给新密钥就清空，避免串用旧凭据。
        if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') patch.apiKey = body.apiKey.trim()
        else if (body.clearApiKey === true) patch.apiKey = ''
        else if (patch.provider && patch.provider !== currentVoice.provider) patch.apiKey = ''
        if (body.asrModel !== undefined) patch.asrModel = String(body.asrModel ?? '').trim()
        if (body.ttsModel !== undefined) patch.ttsModel = String(body.ttsModel ?? '').trim()
        if (body.ttsVoice !== undefined) patch.ttsVoice = String(body.ttsVoice ?? '').trim()
        if (body.format !== undefined) patch.format = String(body.format ?? '').trim()
        if (body.protocol !== undefined) patch.protocol = String(body.protocol ?? '').trim()
        if (body.autoRead !== undefined) {
          if (typeof body.autoRead !== 'boolean') throw new HttpError(400, 'autoRead 必须是布尔值')
          patch.autoRead = body.autoRead
        }
        if (body.recordSeconds !== undefined) patch.recordSeconds = body.recordSeconds
        let next
        try {
          next = mergeVoiceConfig(api.liveConfig.voice, patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        let saved
        try {
          saved = await saveConfig({ voice: next })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        api.liveConfig = { ...api.liveConfig, voice: saved.voice }
        sendJson(res, 200, voicePayload())
        return
      },
    },
    {
      method: 'POST',
      path: '/api/voice/transcribe',
      handler: async (req, res, url, method) => {
        const audio: any = await readBytes(req, MAX_VOICE_BYTES)
        if (!audio.length) throw new HttpError(400, '录音内容为空')
        const wanted = String(url.searchParams.get('format') ?? '').trim()
        const type = String(req.headers['content-type'] ?? '').toLowerCase()
        const format = wanted || (type.includes('mpeg') || type.includes('mp3')
          ? 'mp3'
          : type.includes('webm')
            ? 'webm'
            : type.includes('ogg')
              ? 'ogg'
              : type.includes('mp4') || type.includes('m4a')
                ? 'm4a'
                : 'wav')
        let result
        try {
          result = await transcribeAudio(audio, { config: api.liveConfig, format })
        } catch (error) {
          throw new HttpError(/未配置/.test(error.message) ? 400 : 502, error.message)
        }
        sendJson(res, 200, { ok: true, ...result })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/voice/tts',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const text = String(body.text ?? '').trim()
        if (!text) throw new HttpError(400, '缺少要朗读的文本')
        let result
        try {
          result = await synthesizeSpeech(text, {
            config: api.liveConfig,
            ...(typeof body.format === 'string' && body.format.trim() ? { format: body.format.trim() } : {}),
          })
        } catch (error) {
          throw new HttpError(/未配置/.test(error.message) ? 400 : 502, error.message)
        }
        res.writeHead(200, {
          'content-type': result.mime,
          'content-length': result.audio.length,
          'cache-control': 'no-store',
          'x-voice-model': encodeURIComponent(result.model),
        })
        res.end(result.audio)
        return
      },
    },
  ]
}
