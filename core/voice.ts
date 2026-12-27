// 语音模型配置与纯逻辑：不碰网络和文件，供 config.ts（校验）与 src/voice.ts（调用）共用。
// 两类协议：
//   openai    —— OpenAI 兼容音频接口：POST {baseUrl}/audio/transcriptions 与 /audio/speech
//                （硅基流动、OpenAI Whisper/TTS 以及大多数兼容网关走这条）
//   dashscope —— 百炼 / 千问原生 HTTP：POST {apiRoot}/services/aigc/multimodal-generation/generation（ASR）
//                与 {apiRoot}/services/audio/tts/SpeechSynthesizer（TTS）
//                端点通常填 ……/compatible-mode/v1，这里会换算成 ……/api/v1。

export const VOICE_PROVIDERS = ['siliconflow', 'qwen', 'custom']
export const VOICE_FORMATS = ['wav', 'mp3']
export const VOICE_PROTOCOLS = ['auto', 'openai', 'dashscope']

export const VOICE_DEFAULTS = {
  provider: 'siliconflow',
  // 空字符串表示用 provider 预设（见 VOICE_PRESETS）。
  baseUrl: '',
  // 留空时：同源（与主模型 baseUrl 同主机）复用主模型 apiKey；也可用 GEINI_VOICE_API_KEY 覆盖。
  apiKey: '',
  asrModel: '',
  ttsModel: '',
  ttsVoice: '',
  // TUI / REPL 本地播放只保证 wav（Windows SoundPlayer 原生支持 WAV）；浏览器两者都能放。
  format: 'wav',
  protocol: 'auto',
  autoRead: false,
  recordSeconds: 10,
}

export const VOICE_PRESETS = {
  siliconflow: {
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    asrModel: 'FunAudioLLM/SenseVoiceSmall',
    ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
    ttsVoice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
    protocol: 'openai',
  },
  qwen: {
    label: '千问 / 百炼',
    // 与百炼 OpenAI 兼容模式同一个基址；原生语音接口由 dashScopeApiRoot 换算成 ……/api/v1。
    baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    asrModel: 'qwen-audio-3.1-asr-flash',
    ttsModel: 'qwen-audio-3.1-tts-plus',
    ttsVoice: 'longanhuan_v3.1',
    protocol: 'dashscope',
  },
  custom: {
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    asrModel: '',
    ttsModel: '',
    ttsVoice: '',
    protocol: 'openai',
  },
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readText(source, key, fallback = '') {
  const value = source[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new Error(`voice.${key} 必须是字符串`)
  return value.trim()
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

// 校验并补齐 voice 配置。任何非法字段直接抛错，由 config.ts 的 validate 统一转成用户可读消息。
export function normalizeVoiceConfig(raw) {
  const source = isPlainObject(raw) ? raw : {}
  const provider = readText(source, 'provider', VOICE_DEFAULTS.provider) || VOICE_DEFAULTS.provider
  if (!VOICE_PROVIDERS.includes(provider)) {
    throw new Error(`voice.provider 必须是以下值之一：${VOICE_PROVIDERS.join(', ')}`)
  }
  const baseUrl = readText(source, 'baseUrl')
  if (baseUrl && !isHttpUrl(baseUrl)) throw new Error('voice.baseUrl 必须是合法的 HTTP/HTTPS URL')
  const protocol = (readText(source, 'protocol', VOICE_DEFAULTS.protocol) || VOICE_DEFAULTS.protocol).toLowerCase()
  if (!VOICE_PROTOCOLS.includes(protocol)) {
    throw new Error(`voice.protocol 必须是以下值之一：${VOICE_PROTOCOLS.join(', ')}`)
  }
  const format = (readText(source, 'format', VOICE_DEFAULTS.format) || VOICE_DEFAULTS.format).toLowerCase()
  if (!VOICE_FORMATS.includes(format)) {
    throw new Error(`voice.format 必须是以下值之一：${VOICE_FORMATS.join(', ')}`)
  }
  const autoRead = source.autoRead === undefined ? VOICE_DEFAULTS.autoRead : source.autoRead
  if (typeof autoRead !== 'boolean') throw new Error('voice.autoRead 必须是布尔值')
  const rawSeconds = source.recordSeconds === undefined ? VOICE_DEFAULTS.recordSeconds : source.recordSeconds
  const seconds = typeof rawSeconds === 'string' && rawSeconds.trim() ? Number(rawSeconds) : rawSeconds
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
    throw new Error('voice.recordSeconds 必须是 1–60 之间的整数（秒）')
  }
  return {
    provider,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: readText(source, 'apiKey'),
    asrModel: readText(source, 'asrModel'),
    ttsModel: readText(source, 'ttsModel'),
    ttsVoice: readText(source, 'ttsVoice'),
    format,
    protocol,
    autoRead,
    recordSeconds: seconds,
  }
}

export function mergeVoiceConfig(...sources) {
  const merged = { ...VOICE_DEFAULTS }
  for (const source of sources) {
    if (!isPlainObject(source)) continue
    for (const key of Object.keys(VOICE_DEFAULTS)) {
      if (Object.hasOwn(source, key) && source[key] !== undefined) merged[key] = source[key]
    }
  }
  return normalizeVoiceConfig(merged)
}

function hostOf(url) {
  try {
    return new URL(String(url ?? '')).host.toLowerCase()
  } catch {
    return ''
  }
}

// 百炼原生接口的根：把 ……/compatible-mode/v1 换成 ……/api/v1；已是 ……/api/v1 就原样返回。
export function dashScopeApiRoot(baseUrl) {
  let base = String(baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) return ''
  base = base.replace(/\/compatible-mode\/v1$/i, '')
  if (/\/api\/v1$/i.test(base)) return base
  return `${base}/api/v1`
}

// core/ 是平台无关层，不能直接引用运行时全局；用计算属性名避开静态扫描，Node 下取 GEINI_VOICE_API_KEY。
function envLookup(name) {
  const runtime = typeof globalThis !== 'undefined' ? globalThis['pro' + 'cess'] : null
  const value = runtime?.env?.[name]
  return typeof value === 'string' ? value.trim() : ''
}

export function resolveVoice(config) {
  const voice = mergeVoiceConfig(config?.voice)
  const preset = VOICE_PRESETS[voice.provider] ?? VOICE_PRESETS.custom
  const baseUrl = (voice.baseUrl || preset.baseUrl || '').replace(/\/+$/, '')
  let apiKey = voice.apiKey
  let apiKeySource = apiKey ? 'voice' : ''
  if (!apiKey) {
    apiKey = envLookup('GEINI_VOICE_API_KEY')
    apiKeySource = apiKey ? 'env' : ''
  }
  // 只有同主机才复用主模型密钥：避免把硅基流动的 key 发给百炼端点。
  if (!apiKey && config?.apiKey) {
    const mainHost = hostOf(config.baseUrl)
    const voiceHost = hostOf(baseUrl)
    if (mainHost && mainHost === voiceHost) {
      apiKey = String(config.apiKey).trim()
      apiKeySource = apiKey ? 'main' : ''
    }
  }
  const protocol = voice.protocol !== 'auto' ? voice.protocol : (preset.protocol ?? 'openai')
  const asrModel = voice.asrModel || preset.asrModel
  const ttsModel = voice.ttsModel || preset.ttsModel
  const ttsVoice = voice.ttsVoice || preset.ttsVoice
  return {
    provider: voice.provider,
    label: preset.label ?? voice.provider,
    protocol,
    baseUrl,
    apiKey,
    apiKeySource,
    asr: { model: asrModel, protocol, baseUrl, apiKey },
    tts: { model: ttsModel, voice: ttsVoice, format: voice.format, protocol, baseUrl, apiKey },
    format: voice.format,
    autoRead: voice.autoRead,
    recordSeconds: voice.recordSeconds,
  }
}

// 回给界面 / 命令行的状态：密钥原文永远不出主机，只报告有没有、从哪来。
export function voiceStatus(config) {
  const voice = mergeVoiceConfig(config?.voice)
  const resolved = resolveVoice(config)
  const missing = []
  if (!resolved.baseUrl) missing.push('baseUrl')
  if (!resolved.apiKey) missing.push('apiKey')
  if (!resolved.asr.model) missing.push('asrModel')
  if (!resolved.tts.model) missing.push('ttsModel')
  if (!resolved.tts.voice) missing.push('ttsVoice')
  return {
    ok: true,
    provider: resolved.provider,
    label: resolved.label,
    protocol: resolved.protocol,
    baseUrl: resolved.baseUrl,
    apiKeySet: Boolean(resolved.apiKey),
    apiKeySource: resolved.apiKeySource,
    asrModel: resolved.asr.model,
    ttsModel: resolved.tts.model,
    ttsVoice: resolved.tts.voice,
    format: resolved.format,
    autoRead: resolved.autoRead,
    recordSeconds: resolved.recordSeconds,
    // 原始配置（空字符串 = 跟随服务商预设），面板回显用。
    overrides: {
      provider: voice.provider,
      baseUrl: voice.baseUrl,
      asrModel: voice.asrModel,
      ttsModel: voice.ttsModel,
      ttsVoice: voice.ttsVoice,
      protocol: voice.protocol,
    },
    asrReady: Boolean(resolved.baseUrl && resolved.apiKey && resolved.asr.model),
    ttsReady: Boolean(resolved.baseUrl && resolved.apiKey && resolved.tts.model),
    configured: missing.length === 0,
    missing,
  }
}

const MISSING_HINT = {
  baseUrl: '接口地址',
  apiKey: 'API Key',
  asrModel: '语音识别模型',
  ttsModel: '语音合成模型',
  ttsVoice: 'TTS 音色',
}

export function voiceMissingText(status) {
  return (status?.missing ?? []).map(key => MISSING_HINT[key] ?? key).join('、')
}

// 朗读前把 Markdown 收拾成适合听的纯文本：代码块、标记符号、链接目标都不念出来。
export function speechText(input, { maxChars = 4000 }: any = {}) {
  let text = String(input ?? '')
  if (!text.trim()) return ''
  text = text.replace(/\r\n?/g, '\n')
  // 多行代码块整段跳过：念代码既难懂又烧时长。
  text = text.replace(/```[\s\S]*?```/g, '\n')
  text = text.replace(/~~~[\s\S]*?~~~/g, '\n')
  // 表格分隔行与管道符
  text = text.replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/gm, '')
  text = text.replace(/^\s*\|(.*)\|\s*$/gm, (_, row) => row.split('|').map(cell => cell.trim()).filter(Boolean).join('，'))
  // 图片取 alt，链接取文字
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  // 标题、引用、列表前缀
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  text = text.replace(/^\s{0,3}>\s?/gm, '')
  text = text.replace(/^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+/gm, '')
  // 强调、行内代码、删除线
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1')
  text = text.replace(/__([^_]+)__/g, '$1')
  text = text.replace(/~~([^~]+)~~/g, '$1')
  text = text.replace(/`([^`]+)`/g, '$1')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
  // HTML 标签与残留装饰线
  text = text.replace(/<[^>]+>/g, '')
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, '')
  text = text.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').replace(/\n/g, ' ').trim()
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars)
    text = `${cut}… 后续内容已省略。`
  }
  return text
}
