// TUI 输入坞的粘贴辅助：多行文本落成临时文档，剪贴板图片落盘后挂成待发送附件。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizePastedText } from '../core/tui/paste.ts'
import { t } from '../core/i18n.ts'
import { readClipboardImage } from './clipboard-image.ts'
import { MAX_MEDIA_ATTACHMENTS } from './media.ts'

// 发送失败时回填待发送图片与草稿文字；用户在此期间新写的草稿不被覆盖。
export function restoreTuiDraftOnFailure(state: any, { value = '', media = [], message = '', onOutput = () => {} }: any = {}) {
  const currentMedia = Array.isArray(state.pendingMedia) ? state.pendingMedia : []
  const missing = (Array.isArray(media) ? media : []).filter(item => !currentMedia.includes(item))
  if (missing.length) state.pendingMedia = [...missing, ...currentMedia]
  const text = typeof value === 'string' ? value : ''
  if (text && !String(state.input ?? '').length) {
    state.input = text
    state.cursor = Array.from(text).length
  }
  if (message) onOutput(message)
}

// 每次 TUI 启动一个临时目录存多行粘贴；退出时统一清理。
export function createPastedDocumentStore() {
  let dir: string | null = null
  let seq = 0
  return {
    save(text: string) {
      const normalized = normalizePastedText(text)
      if (!dir) dir = mkdtempSync(join(tmpdir(), 'geini-paste-'))
      seq += 1
      const name = `paste-${seq}.md`
      const docPath = join(dir, name)
      writeFileSync(docPath, normalized.endsWith('\n') ? normalized : `${normalized}\n`, 'utf8')
      return {
        id: `doc-${seq}`,
        name,
        path: docPath,
        text: normalized,
        lines: normalized.replace(/\n$/, '').split('\n').length,
      }
    },
    cleanup() {
      if (!dir) return
      const target = dir
      dir = null
      try {
        rmSync(target, { recursive: true, force: true })
      } catch {
        // 临时文档清理失败不应盖住退出流程；系统临时目录会自行回收。
      }
    },
  }
}

// 读取剪贴板图片并放进待发送列表；结果通过 state.status + 重绘反馈，不阻塞按键循环。
export async function pasteImageIntoState(state: any, options: any = {}) {
  const { cwd, readImage = readClipboardImage, requestDraw = () => {}, closed = () => false } = options
  const current = () => (Array.isArray(state.pendingMedia) ? state.pendingMedia : [])
  const limitMessage = () => {
    state.status = t('每条消息最多附加 {n} 张图片', { n: MAX_MEDIA_ATTACHMENTS })
    requestDraw()
    return false
  }
  if (closed()) return false
  if (current().length >= MAX_MEDIA_ATTACHMENTS) return limitMessage()
  state.status = t('正在读取剪贴板图片…')
  requestDraw()
  let result
  try {
    result = await readImage({ cwd })
  } catch (error) {
    result = { ok: false, reason: 'error', message: error?.message ?? String(error) }
  }
  if (closed()) return false
  if (!result?.ok) {
    state.status = result?.reason === 'empty'
      ? t('剪贴板里没有图片（先截图或复制一张图片，再按 Ctrl+V）')
      : t('读取剪贴板图片失败：{error}', { error: result?.message ?? '未知错误' })
    requestDraw()
    return false
  }
  // 读取期间可能又贴了别的图：超过上限就不收这一张。
  if (current().length >= MAX_MEDIA_ATTACHMENTS) return limitMessage()
  state.pendingMedia = [...current(), result.media]
  state.status = t('已附加图片：{name} · 按 Enter 发送', { name: result.media.name })
  requestDraw()
  return true
}

// 对话正文里回显用户消息时，把附带图片的名字写清楚（模型看到的是真正的图片块）。
export function tuiUserEcho(value: any, media: any[] = []) {
  const caption = String(value ?? '').trim()
  if (!media?.length) return caption
  const names = media.map(item => item.name ?? 'image').join('、')
  const note = t('（已附加 {n} 张图片：{names}）', { n: media.length, names })
  return caption ? `${caption}\n${note}` : note
}