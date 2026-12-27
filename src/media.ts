import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024
export const MAX_MEDIA_ATTACHMENTS = 5
// 缓存上限不能小于单条消息可带的附件数：否则 5 附件消息每轮都互相驱逐，永远命中不了缓存。
export const MEDIA_CACHE_LIMIT = MAX_MEDIA_ATTACHMENTS

const TYPES = {
  '.3gp': ['video', 'video/3gpp'],
  '.aac': ['audio', 'audio/aac'],
  '.aiff': ['audio', 'audio/aiff'],
  '.avif': ['image', 'image/avif'],
  '.avi': ['video', 'video/x-msvideo'],
  '.bmp': ['image', 'image/bmp'],
  '.caf': ['audio', 'audio/x-caf'],
  '.flac': ['audio', 'audio/flac'],
  '.flv': ['video', 'video/x-flv'],
  '.gif': ['image', 'image/gif'],
  '.heic': ['image', 'image/heic'],
  '.heif': ['image', 'image/heif'],
  '.jpeg': ['image', 'image/jpeg'],
  '.jpg': ['image', 'image/jpeg'],
  '.m4a': ['audio', 'audio/mp4'],
  '.m4b': ['audio', 'audio/mp4'],
  '.m4v': ['video', 'video/x-m4v'],
  '.mkv': ['video', 'video/x-matroska'],
  '.mov': ['video', 'video/quicktime'],
  '.mp3': ['audio', 'audio/mpeg'],
  '.mp4': ['video', 'video/mp4'],
  '.mpeg': ['video', 'video/mpeg'],
  '.mpg': ['video', 'video/mpeg'],
  '.oga': ['audio', 'audio/ogg'],
  '.ogg': ['audio', 'audio/ogg'],
  '.opus': ['audio', 'audio/opus'],
  '.png': ['image', 'image/png'],
  '.tif': ['image', 'image/tiff'],
  '.tiff': ['image', 'image/tiff'],
  '.wav': ['audio', 'audio/wav'],
  '.webm': ['video', 'video/webm'],
  '.webp': ['image', 'image/webp'],
  '.wma': ['audio', 'audio/x-ms-wma'],
  '.wmv': ['video', 'video/x-ms-wmv'],
}

export function mediaTypeForPath(file) {
  const found = TYPES[path.extname(String(file ?? '')).toLowerCase()]
  return found ? { kind: found[0], mediaType: found[1] } : null
}

async function mediaReference(file, { name = path.basename(file), root = null }: any = {}) {
  const resolved = path.resolve(file)
  const target = root ? await realpath(resolved) : resolved
  if (root) {
    const rootPath = await realpath(root)
    const relative = path.relative(rootPath, target)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('多媒体附件必须位于工作区上传目录中')
    }
  }
  const type = mediaTypeForPath(target)
  if (!type) throw new Error(`不支持的多媒体文件类型：${path.basename(target)}`)
  const info = await stat(target)
  if (!info.isFile()) throw new Error(`附件不是普通文件：${target}`)
  if (info.size <= 0) throw new Error(`附件为空：${path.basename(target)}`)
  if (info.size > MAX_MEDIA_BYTES) {
    throw new Error(`附件超过 25 MiB：${path.basename(target)}`)
  }
  return { path: target, name: path.basename(name), size: info.size, ...type }
}

export async function mediaReferencesFromPaths(files, cwd = process.cwd()) {
  if (!Array.isArray(files)) throw new Error('附件列表格式无效')
  if (files.length > MAX_MEDIA_ATTACHMENTS) throw new Error(`每条消息最多附加 ${MAX_MEDIA_ATTACHMENTS} 个多媒体文件`)
  return Promise.all(files.map(file => {
    const value = String(file ?? '').trim()
    if (!value) throw new Error('附件路径不能为空')
    return mediaReference(path.resolve(cwd, value))
  }))
}

export async function mediaReferencesFromUploads(files, uploadsDir) {
  if (!Array.isArray(files)) throw new Error('附件列表格式无效')
  if (files.length > MAX_MEDIA_ATTACHMENTS) throw new Error(`每条消息最多附加 ${MAX_MEDIA_ATTACHMENTS} 个多媒体文件`)
  return Promise.all(files.map(file => {
    const value = String(file ?? '').trim()
    if (!value) throw new Error('附件路径不能为空')
    return mediaReference(value, { root: uploadsDir })
  }))
}

function runProcess(command, args, { maxOutput = MAX_MEDIA_BYTES * 2, timeoutMs = 120_000 }: any = {}) {
  return new Promise<any>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const stdout = []
    const stderr = []
    let outputSize = 0
    let errorSize = 0
    let settled = false
    const timer = setTimeout(() => {
      child.kill()
      fail(new Error(`${command} 处理媒体超时（${timeoutMs} ms）`))
    }, timeoutMs)
    const fail = error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
    child.stdout.on('data', chunk => {
      if (settled) return
      outputSize += chunk.length
      if (outputSize > maxOutput) {
        child.kill()
        fail(new Error('媒体转换结果过大，请缩短或压缩文件后重试'))
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', chunk => {
      if (settled) return
      if (errorSize < 4096) {
        const take = chunk.subarray(0, 4096 - errorSize)
        stderr.push(take)
        errorSize += take.length
      }
    })
    child.once('error', error => {
      fail((error as any).code === 'ENOENT'
        ? new Error('处理视频或转换媒体格式需要安装 ffmpeg 并确保它可从 PATH 调用')
        : error)
    })
    child.once('close', code => {
      if (settled) return
      clearTimeout(timer)
      settled = true
      if (code !== 0) {
        reject(new Error(`ffmpeg 处理媒体失败：${Buffer.concat(stderr).toString('utf8').trim() || `退出码 ${code}`}`))
        return
      }
      resolve(Buffer.concat(stdout))
    })
  })
}

function jpegFrames(buffer) {
  const frames = []
  let cursor = 0
  while (cursor < buffer.length) {
    const start = buffer.indexOf(Buffer.from([0xff, 0xd8]), cursor)
    if (start === -1) break
    const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 2)
    if (end === -1) break
    frames.push(buffer.subarray(start, end + 2))
    cursor = end + 2
    if (frames.length === 12) break
  }
  return frames
}

async function videoFrames(file) {
  const output = await runProcess('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file,
    '-vf', 'fps=1/2,scale=1024:-2',
    '-frames:v', '12', '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
  ], { maxOutput: MAX_MEDIA_BYTES * 2 })
  const frames = jpegFrames(output)
  if (!frames.length) throw new Error(`无法从视频中提取画面：${path.basename(file)}`)
  return frames
}

async function audioData(file, mediaType) {
  if (mediaType === 'audio/mpeg' || mediaType === 'audio/wav') {
    return { data: (await readFile(file)).toString('base64'), format: mediaType === 'audio/wav' ? 'wav' : 'mp3' }
  }
  const wav = await runProcess('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', 'pipe:1',
  ], { maxOutput: MAX_MEDIA_BYTES })
  return { data: wav.toString('base64'), format: 'wav' }
}

async function resolveMedia(block, provider) {
  const type = mediaTypeForPath(block.path)
  if (!type || type.mediaType !== block.mediaType) {
    throw new Error(`多媒体附件类型已变化或不受支持：${block.name ?? block.path}`)
  }
  if (type.kind === 'image') {
    let data = await readFile(block.path)
    let mediaType = type.mediaType
    if (['image/avif', 'image/bmp', 'image/heic', 'image/heif', 'image/tiff'].includes(mediaType)) {
      data = await runProcess('ffmpeg', [
        '-nostdin', '-v', 'error', '-i', block.path, '-frames:v', '1',
        '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
      ], { maxOutput: MAX_MEDIA_BYTES })
      mediaType = 'image/jpeg'
    }
    return [{
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data: data.toString('base64') },
    }]
  }
  if (type.kind === 'audio') {
    if (provider === 'anthropic') {
      throw new Error('当前 Anthropic Messages 协议不支持音频输入；请切换到支持音频输入的 OpenAI Chat/Responses 模型。')
    }
    if (provider === 'zai-agent') {
      throw new Error('Agent Chat 协议只接受文本与图片；请改用 dashscope 或 OpenAI 兼容协议来发送音频。')
    }
    return [{ type: 'audio', ...await audioData(block.path, type.mediaType) }]
  }
  const frames = await videoFrames(block.path)
  return [
    { type: 'text', text: `视频附件 ${block.name ?? path.basename(block.path)}：按约每 2 秒抽取画面，最多 12 帧；未处理音轨。` },
    ...frames.map(frame => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: frame.toString('base64') },
    })),
  ]
}

export async function prepareMediaPayload(payload, provider, cache = null) {
  const messages = []
  for (const message of payload.messages ?? []) {
    if (!Array.isArray(message.content) || !message.content.some(block => block?.type === 'media')) {
      messages.push(message)
      continue
    }
    const content = []
    for (const block of message.content) {
      if (block?.type !== 'media') {
        content.push(block)
        continue
      }
      const info = await stat(block.path)
      const type = mediaTypeForPath(block.path)
      if (!type || type.mediaType !== block.mediaType) {
        throw new Error(`多媒体附件类型已变化或不受支持：${block.name ?? block.path}`)
      }
      if (!info.isFile() || info.size <= 0 || info.size > MAX_MEDIA_BYTES) {
        throw new Error(`多媒体附件无法读取或超过 25 MiB：${block.name ?? block.path}`)
      }
      const key = `${provider}\n${block.path}\n${block.mediaType}\n${info.size}\n${info.mtimeMs}`
      let prepared = cache?.get(key)
      if (prepared) {
        cache.delete(key)
        cache.set(key, prepared)
      } else {
        prepared = resolveMedia(block, provider)
        if (cache) {
          cache.set(key, prepared)
          while (cache.size > MEDIA_CACHE_LIMIT) cache.delete(cache.keys().next().value)
        }
      }
      try {
        content.push(...await prepared)
      } catch (error) {
        if (cache?.get(key) === prepared) cache.delete(key)
        throw error
      }
    }
    messages.push({ ...message, content })
  }
  return { ...payload, messages }
}
