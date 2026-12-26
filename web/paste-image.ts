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

// 逐张上传并挂到对话附件栏；每张独立报错，失败不影响同一批其他图片。
export function queuePastedImages(files: any[], deps: any) {
  const { state, headers, addAttachment, showToast } = deps
  for (const file of files) {
    state.pasteImageSeq = (state.pasteImageSeq || 0) + 1
    const name = pastedImageName(file, state.pasteImageSeq)
    if (!name) continue
    state.pasteUploads += 1
    state.pasteChain = state.pasteChain
      .then(async () => {
        try {
          const response = await fetch('/api/upload', {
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