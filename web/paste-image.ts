// 与后端 src/media.ts 的 MAX_MEDIA_ATTACHMENTS / MAX_MEDIA_BYTES 及上传端点上限保持一致（web 不可反向 import src）。
export const MAX_PASTED_MEDIA_COUNT = 5
export const MAX_PASTED_MEDIA_BYTES = 25 * 1024 * 1024
const MEDIA_FILE_NAME_RE = /\.(?:3gp|aac|aiff|avif|avi|bmp|caf|flac|flv|gif|heic|heif|jpe?g|m4[abv]|mkv|mov|mp3|mp4|mpeg|mpg|oga|ogg|opus|png|tiff?|wav|webm|webp|wma|wmv)$/i

function countExistingMedia(state: any, explicit?: number) {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return Math.max(0, explicit)
  const list = Array.isArray(state?.attachments) ? state.attachments : []
  return list.filter(item => item?.kind === 'file' && MEDIA_FILE_NAME_RE.test(String(item.name || item.path || ''))).length
}

// 对话输入框粘贴图片：从剪贴板取出图片文件，上传到工作区上传目录并挂成待发送附件。
// 上传与发送共用 state.pasteUploads / state.pasteChain，发送前由 settlePasteUploads 等它落定。
const PASTED_IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/tiff': 'tiff',
}

export const IMAGE_FILE_RE = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i

function imageExtension(file: any) {
  const type = String(file?.type || '').toLowerCase().split(';')[0].trim()
  if (PASTED_IMAGE_TYPES[type]) return PASTED_IMAGE_TYPES[type]
  const match = /\.([a-z0-9]+)$/i.exec(String(file?.name || ''))
  if (!match) return ''
  return IMAGE_FILE_RE.test(`.${match[1]}`) ? match[1].toLowerCase() : ''
}

// 截图和「复制图片」在剪贴板里是 File（很多浏览器只放进 items，不放 files）；按类型过滤。
export function clipboardImageFiles(clipboardData: any) {
  const items = clipboardData?.items ? Array.from(clipboardData.items as ArrayLike<any>) : []
  const picked: any[] = []
  for (const item of items) {
    if (!item || item.kind !== 'file' || !/^image\//i.test(String(item.type || ''))) continue
    const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
    if (file && imageExtension(file)) picked.push(file)
  }
  if (picked.length) return picked
  const files = clipboardData?.files ? Array.from(clipboardData.files as ArrayLike<any>) : []
  return files.filter(file => file && /^image\//i.test(String(file.type || '')) && imageExtension(file))
}

export function pastedImageName(file: any, seq: number) {
  const ext = imageExtension(file)
  if (!ext) return ''
  return `pasted-image-${Math.max(1, Number(seq) || 1)}.${ext}`
}

// 纯函数：在浏览器本地按已有媒体计数与单文件 25MiB 上限挑出可上传的图片，避免超 5 张到发送时才被后端整批拒掉。
export function planPastedImages(files: any[], { existingMediaCount = 0, maxCount = MAX_PASTED_MEDIA_COUNT, maxBytes = MAX_PASTED_MEDIA_BYTES }: any = {}) {
  const accepted: any[] = []
  const skippedCount: any[] = []
  const skippedSize: any[] = []
  const baseCount = Math.max(0, Number(existingMediaCount) || 0)
  for (const file of Array.isArray(files) ? files : []) {
    if (Number(file?.size || 0) > maxBytes) skippedSize.push(file)
    else if (baseCount + accepted.length >= maxCount) skippedCount.push(file)
    else accepted.push(file)
  }
  return { accepted, skippedCount, skippedSize }
}

// 逐张上传并挂到对话附件栏；每张独立报错，失败不影响同一批其他图片。
// isStillCurrent 用于防止上传期间切换会话后把附件挂进新会话；fetchImpl 便于测试注入，默认走全局 fetch。
export function queuePastedImages(files: any[], deps: any) {
  const { state, headers, addAttachment, showToast, isStillCurrent, fetchImpl } = deps
  const originSessionId = state.sessionId
  const originCwd = state.cwd
  const stillHere = () => (typeof isStillCurrent === 'function' ? Boolean(isStillCurrent()) : (state.sessionId === originSessionId && state.cwd === originCwd))
  const send = fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const maxCount = Number(deps.maxCount) > 0 ? Number(deps.maxCount) : MAX_PASTED_MEDIA_COUNT
  const maxBytes = Number(deps.maxBytes) > 0 ? Number(deps.maxBytes) : MAX_PASTED_MEDIA_BYTES
  const { accepted, skippedCount, skippedSize } = planPastedImages(files, {
    existingMediaCount: countExistingMedia(state, deps.existingMediaCount), maxCount, maxBytes,
  })
  if (skippedSize.length) showToast(`已跳过 ${skippedSize.length} 张超过 ${Math.round(maxBytes / (1024 * 1024))} MiB 上限的图片（未上传）`)
  if (skippedCount.length) showToast(`每条消息最多附加 ${maxCount} 张图片，已忽略超出的 ${skippedCount.length} 张`)

  for (const file of accepted) {
    state.pasteImageSeq = (state.pasteImageSeq || 0) + 1
    const name = pastedImageName(file, state.pasteImageSeq)
    if (!name) continue
    state.pasteUploads += 1
    state.pasteChain = state.pasteChain
      .then(async () => {
        try {
          const response = await send('/api/upload', {
            method: 'POST',
            headers: {
              ...headers(),
              'x-filename': encodeURIComponent(name),
              'content-type': file.type || 'image/png',
            },
            body: file,
          })
          let payload: any = null
          try {
            payload = await response.json()
          } catch {
            // 非 JSON 响应按 HTTP 状态报错。
          }
          if (!response.ok) throw new Error(payload?.error ?? `${response.status} ${response.statusText}`)
          if (!stillHere()) {
            showToast('已切换会话：粘贴的图片已上传到原工作区目录，未挂到当前会话附件栏')
            return
          }
          addAttachment({
            kind: 'file',
            name: payload.name ?? name,
            path: payload.path,
            rel: payload.rel,
            size: payload.size ?? file.size,
          }, 'chat')
        } catch (error) {
          showToast(`粘贴图片上传失败：${error.message}`)
        } finally {
          state.pasteUploads -= 1
        }
      })
      .catch(() => {})
  }
}

