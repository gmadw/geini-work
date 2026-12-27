import { acceptSuggestion, closeSuggestions, completeSuggestion, moveSuggestion, refreshSuggestions } from './suggest.ts'
import { sanitizeTuiText } from '../text/width.ts'
import { reduceTuiQuestionKey } from './question.ts'
import { clearTuiSelection } from './select.ts'
import { reduceTuiMouse, scrollTuiBy } from './mouse.ts'
import {
  PASTE_END,
  PASTE_START,
  bracketedPasteText,
  normalizePastedText,
  pastedDocumentText,
} from './paste.ts'

export { tuiPopupHit, tuiTabHit } from './hit.ts'

export { reduceTuiMouse } from './mouse.ts'

// reduceTuiKey 收到以字符串形式内联的鼠标转义序列时需要先识别出来再转交 reduceTuiMouse。
const SGR_MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/
const X10_MOUSE = /^\x1b\[M([\x20-\xff])([\x20-\xff])([\x20-\xff])$/

// 触屏上切换触屏/鼠标模式时没有字母键可组合。Termux 在 alt-screen 下发 Alt+←
// 为 CSI 1;3D（KeyHandler.transformForModifiers，Alt 修饰码为 3）。
// 桌面终端仍用 Ctrl+G（\x07），两边在 reduceTuiKey 里都认。
export const TOGGLE_SELECT_KEY = '\x1b[1;3D'

export function reduceTuiPickerKey(state, key) {
  const picker = state.picker
  const items = picker?.items ?? []
  if (!items.length) return { type: 'cancel-pick' }
  if (key === '\x1b[A') {
    picker.index = (picker.index - 1 + items.length) % items.length
    return null
  }
  if (key === '\x1b[B') {
    picker.index = (picker.index + 1) % items.length
    return null
  }
  if (key === '\r' || key === '\n') return { type: 'pick', value: items[picker.index]?.value ?? null }
  if (key === '\x1b' || key === '\x03' || key === '\x07') return { type: 'cancel-pick' }
  if (/^[1-9]$/.test(key)) {
    const index = Number(key) - 1
    if (index < items.length) return { type: 'pick', value: items[index].value }
  }
  return null
}

function insertTuiInput(state, raw) {
  const text = sanitizeTuiText(raw).replace(/[\r\n\t]/g, ' ')
  if (!text) return
  const chars = Array.from(state.input)
  chars.splice(state.cursor, 0, ...Array.from(text))
  let cursor = state.cursor + Array.from(text).length
  if (chars.length > 4096) {
    const dropped = chars.length - 4096
    chars.splice(0, dropped)
    cursor = Math.max(0, cursor - dropped)
  }
  state.input = chars.join('')
  state.cursor = Math.min(chars.length, cursor)
  if (state.readText) closeSuggestions(state)
  else refreshSuggestions(state)
}

export function reduceTuiKey(state, key, now = Date.now()) {
  const mouse = typeof key === 'string' ? key.match(SGR_MOUSE) : null
  if (mouse) {
    return reduceTuiMouse(state, {
      button: Number(mouse[1]),
      column: Number(mouse[2]),
      row: Number(mouse[3]),
      pressed: mouse[4] === 'M',
      now,
    })
  }
  const legacy = typeof key === 'string' ? key.match(X10_MOUSE) : null
  if (legacy) {
    const code = legacy[1].charCodeAt(0) - 32
    return reduceTuiMouse(state, {
      button: code === 3 ? 0 : code,
      column: legacy[2].charCodeAt(0) - 32,
      row: legacy[3].charCodeAt(0) - 32,
      pressed: code !== 3,
      now,
    })
  }
  const pasteRaw = typeof key === 'string' ? bracketedPasteText(key) : null
  // 直接传入的多行字符串（非括号粘贴的宿主或测试）同样走粘贴逻辑；单字符按键不受影响。
  const rawPaste = pasteRaw !== null || (typeof key === 'string' && key !== '\r' && key !== '\n' && /[\r\n]/.test(key) && key.length > 1)
  if (rawPaste) {
    const text = normalizePastedText(pasteRaw ?? key)
    // 密钥/选择器/确认态里不生成文档：压成单行按普通输入处理，选择器与提问面板维持原行为。
    if (state.picker || state.question) return null
    if (state.readText || state.permission) {
      insertTuiInput(state, text.replace(/\n/g, ' '))
      return null
    }
    const docText = pastedDocumentText(text)
    if (docText !== null) return { type: 'paste-document', text: docText }
    insertTuiInput(state, text)
    return null
  }
  // 分步输入（/model）：回车提交原值，Esc/Ctrl+G 取消。
  // 历史回溯必须挡掉，否则会把上一条命令带进密钥输入框。
  if (state.readText) {
    if (key === '\r' || key === '\n') return { type: 'submit-read', value: state.input }
    if (key === '\x1b' || key === '\x07') return { type: 'cancel-read' }
    if (key === '\x1b[A' || key === '\x1b[B') return null
  }
  if (state.picker) return reduceTuiPickerKey(state, key)
  // 提问面板占着输入区：面板上的按键一律归面板，普通的输入与提交逻辑不能再走。
  if (state.question) return reduceTuiQuestionKey(state, key)
  // 触屏模式下终端在 alt-screen 把手势滑动发成上下键（而不是滚轮）：
  // 这里把它当作内容滚动，避免变成历史回溯或斜杠建议列表里的上下选择。
  if (state.touchMode && (key === '\x1b[A' || key === '\x1b[B')) {
    scrollTuiBy(state, key === '\x1b[A' ? -1 : 1)
    return null
  }
  if (state.selection?.anchor) clearTuiSelection(state.selection)
  if (key === '\x07' || key === TOGGLE_SELECT_KEY) return { type: 'toggle-select' }
  const submit = (value = state.input) => ({ type: 'submit', value })
  const chars = () => Array.from(state.input)
  if (key === '\x03') return { type: 'exit' }
  if (key === '\x04' && !state.input) return { type: 'exit' }
  if (key === '\r' || key === '\n') {
    const value = acceptSuggestion(state)
    return submit(value ?? undefined)
  }
  if (key === '\x7f' || key === '\b') {
    if (state.cursor > 0) {
      const list = chars()
      list.splice(state.cursor - 1, 1)
      state.input = list.join('')
      state.cursor--
      if (state.readText) closeSuggestions(state)
      else refreshSuggestions(state)
    } else if (state.pendingMedia?.length) {
      state.pendingMedia.pop()
      refreshSuggestions(state)
    } else if (state.pendingDocs?.length) {
      state.pendingDocs.pop()
      refreshSuggestions(state)
    }
    return null
  }
  if (key === '\x15') {
    const list = chars()
    state.input = list.slice(state.cursor).join('')
    state.cursor = 0
    if (state.readText) closeSuggestions(state)
    else refreshSuggestions(state)
    return null
  }
  if (key === '\x01') {
    state.cursor = 0
    return null
  }
  if (key === '\x05') {
    state.cursor = chars().length
    return null
  }
  if (key === '\x1b[D' || key === '\x1b[1;5D') {
    state.cursor = Math.max(0, state.cursor - 1)
    return null
  }
  if (key === '\x1b[C' || key === '\x1b[1;5C') {
    state.cursor = Math.min(chars().length, state.cursor + 1)
    return null
  }
  if (key === '\x1b[1;5A') {
    scrollTuiBy(state, -1)
    return null
  }
  if (key === '\x1b[1;5B') {
    scrollTuiBy(state, 1)
    return null
  }
  if (key === '\x1b[A') {
    if (moveSuggestion(state, -1)) return null
    if (state.historyIndex === state.history.length) state.draft = state.input
    state.historyIndex = Math.max(0, state.historyIndex - 1)
    state.input = state.history[state.historyIndex] ?? state.input
    state.cursor = chars().length
    refreshSuggestions(state)
    return null
  }
  if (key === '\x1b[B') {
    if (moveSuggestion(state, 1)) return null
    state.historyIndex = Math.min(state.history.length, state.historyIndex + 1)
    state.input = state.historyIndex === state.history.length ? state.draft : state.history[state.historyIndex]
    state.cursor = chars().length
    refreshSuggestions(state)
    return null
  }
  const page = Math.max(1, state.height - 3)
  if (key === '\x1b[5~') {
    state.bottom = false
    state.scroll = Math.max(0, state.scroll - page)
    return null
  }
  if (key === '\x1b[6~') {
    state.bottom = false
    state.scroll += page
    return null
  }
  if (key === '\x1b[H' || key === '\x1b[1~') {
    state.bottom = false
    state.scroll = 0
    return null
  }
  if (key === '\x1b[F' || key === '\x1b[4~') {
    state.bottom = true
    state.scroll = Number.MAX_SAFE_INTEGER
    return null
  }
  if (key === '\x1b') {
    closeSuggestions(state)
    return null
  }
  if (key === '\t') {
    completeSuggestion(state)
    return null
  }
  if (key.startsWith('\x1b')) return null
  insertTuiInput(state, key)
  return null
}

export function parseKeys(data) {
  const keys = []
  let i = 0
  while (i < data.length) {
    const rest = data.slice(i)
    // 括号粘贴整段只产出一个键：内部换行不能被拆成回车逐个提交。
    if (rest.startsWith(PASTE_START)) {
      const end = rest.indexOf(PASTE_END, PASTE_START.length)
      if (end < 0) break
      const stop = end + PASTE_END.length
      keys.push(rest.slice(0, stop))
      i += stop
      continue
    }
    const mouse = rest.match(/^\x1b\[<\d+;\d+;\d+[Mm]/)
    if (mouse) {
      keys.push(mouse[0])
      i += mouse[0].length
      continue
    }
    const legacy = rest.match(/^\x1b\[M[\x20-\xff]{0,3}/)
    if (legacy) {
      if (legacy[0].length < 6) break
      keys.push(legacy[0])
      i += 6
      continue
    }
    const match = rest.match(/^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.)/)
    if (match) {
      keys.push(match[0])
      i += match[0].length
      continue
    }
    if (/^\x1b(?:\[<[0-9;]*|\[[0-9;?]*[ -/]*|O)?$/.test(rest)) break
    const char = String.fromCodePoint(data.codePointAt(i))
    i += char.length
    keys.push(char)
  }
  return { keys, pending: data.slice(i) }
}
