// 浏览器端录音：getUserMedia → WebAudio 采样 → 16 kHz 单声道 16-bit WAV。
// 统一输出 WAV：硅基流动与百炼的 ASR 都直接吃 16k 单声道 WAV，不必赌 MediaRecorder 的容器格式。
// 纯编码函数放在文件顶部且不碰 DOM，Node 单测可以直接 import 校验 WAV 头。

export const TARGET_RATE = 16000

// 线性插值降采样：16k 语音对音质要求不高，线性足够且无依赖。
export function downsample(samples, fromRate, toRate = TARGET_RATE) {
  const input = samples instanceof Float32Array ? samples : Float32Array.from(samples ?? [])
  if (!input.length || fromRate <= 0) return new Float32Array(0)
  if (fromRate === toRate) return input.slice()
  const ratio = fromRate / toRate
  const length = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(length)
  for (let index = 0; index < length; index++) {
    const position = index * ratio
    const left = Math.floor(position)
    const right = Math.min(left + 1, input.length - 1)
    const weight = position - left
    output[index] = input[left] * (1 - weight) + input[right] * weight
  }
  return output
}

// Float32 [-1, 1] → 16-bit PCM WAV（44 字节头 + 数据）。
export function encodeWav(samples, sampleRate = TARGET_RATE) {
  const input = samples instanceof Float32Array ? samples : Float32Array.from(samples ?? [])
  const bytesPerSample = 2
  const dataSize = input.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeText = (offset, text) => {
    for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index))
  }
  writeText(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeText(8, 'WAVE')
  writeText(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeText(36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let index = 0; index < input.length; index++) {
    const clamped = Math.max(-1, Math.min(1, input[index]))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }
  return buffer
}

export function mergeChunks(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

function pickMediaMime() {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported?.(type)) return type
    } catch {
      // 继续试下一个
    }
  }
  return ''
}

function formatFromMime(mime) {
  const type = String(mime ?? '').toLowerCase()
  if (type.includes('webm')) return 'webm'
  if (type.includes('mp4') || type.includes('m4a') || type.includes('aac')) return 'm4a'
  if (type.includes('ogg')) return 'ogg'
  if (type.includes('mpeg') || type.includes('mp3')) return 'mp3'
  return 'wav'
}

// 一次麦克风录音会话：start() → stop()（返回 { blob, format, mime }）或 cancel()。
export class MicRecorder {
  declare _stream: any
  declare _ctx: any
  declare _nodes: any
  declare _chunks: any
  declare _sampleRate: any
  declare _startedAt: any
  declare _mediaRecorder: any
  declare _mediaChunks: any
  declare _mediaMime: any

  constructor() {
    this._stream = null
    this._ctx = null
    this._nodes = []
    this._chunks = []
    this._sampleRate = TARGET_RATE
    this._startedAt = 0
    this._mediaRecorder = null
    this._mediaChunks = []
    this._mediaMime = ''
  }

  async start() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风录音（需要 localhost 或 HTTPS 环境）')
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    this._stream = stream
    this._startedAt = Date.now()
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
    if (!AudioCtx) {
      for (const track of stream.getTracks?.() ?? []) {
        try {
          track.stop()
        } catch {
          // 忽略
        }
      }
      this._stream = null
      throw new Error('当前浏览器不支持 Web Audio 录音')
    }
    const ctx = new AudioCtx()
    this._ctx = ctx
    this._sampleRate = ctx.sampleRate
    if (typeof ctx.createScriptProcessor === 'function') {
      const source = ctx.createMediaStreamSource(stream)
      const processor = ctx.createScriptProcessor(4096, 1, 1)
      this._chunks = []
      processor.onaudioprocess = event => {
        const input = event.inputBuffer.getChannelData(0)
        const copy = new Float32Array(input.length)
        copy.set(input)
        this._chunks.push(copy)
      }
      const silent = ctx.createGain()
      silent.gain.value = 0
      source.connect(processor)
      processor.connect(silent)
      silent.connect(ctx.destination)
      this._nodes = [source, processor, silent]
      return
    }
    // 老浏览器没有 ScriptProcessor 时退到 MediaRecorder，输出 webm/mp4 交给服务端识别。
    const mime = pickMediaMime()
    this._mediaMime = mime
    this._mediaChunks = []
    this._mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    this._mediaRecorder.ondataavailable = event => {
      if (event.data?.size) this._mediaChunks.push(event.data)
    }
    this._mediaRecorder.start()
  }

  elapsedMs() {
    return this._startedAt ? Date.now() - this._startedAt : 0
  }

  _release() {
    for (const node of this._nodes) {
      try {
        node.disconnect()
      } catch {
        // 已断开
      }
    }
    this._nodes = []
    if (this._mediaRecorder) {
      try {
        if (this._mediaRecorder.state !== 'inactive') this._mediaRecorder.stop()
      } catch {
        // 忽略
      }
      this._mediaRecorder = null
    }
    for (const track of this._stream?.getTracks?.() ?? []) {
      try {
        track.stop()
      } catch {
        // 忽略
      }
    }
    this._stream = null
    const ctx = this._ctx
    this._ctx = null
    if (ctx) {
      try {
        ctx.close?.().catch?.(() => {})
      } catch {
        // 忽略
      }
    }
  }

  async stop() {
    const recorder = this._mediaRecorder
    if (recorder) {
      await new Promise<void>(resolve => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          resolve()
        }
        recorder.addEventListener('stop', finish, { once: true })
        try {
          if (recorder.state !== 'inactive') recorder.stop()
          else finish()
        } catch {
          finish()
        }
        setTimeout(finish, 500)
      })
      this._mediaRecorder = null
    }
    const mediaChunks = this._mediaChunks.slice()
    const mediaMime = this._mediaMime
    this._release()
    if (mediaMime) {
      const blob = new Blob(mediaChunks, { type: mediaMime.split(';')[0] })
      return { blob, format: formatFromMime(mediaMime), mime: blob.type }
    }
    const rate = this._sampleRate
    const merged = mergeChunks(this._chunks)
    this._chunks = []
    const down = downsample(merged, rate, TARGET_RATE)
    const blob = new Blob([encodeWav(down, TARGET_RATE)], { type: 'audio/wav' })
    return { blob, format: 'wav', mime: 'audio/wav' }
  }

  cancel() {
    this._chunks = []
    this._mediaChunks = []
    this._mediaMime = ''
    this._release()
  }
}