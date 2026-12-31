import {
  clipTuiLine,
  displayWidth,
  fitTuiText,
  layoutTuiInput,
  sanitizeTuiText,
  sliceTuiCells,
  wrapTuiLines,
} from '../text/width.ts'
import { createTuiSelection } from './select.ts'
import { t } from '../i18n.ts'

export * from './palette.ts'
export * from './rows.ts'
export * from './frame.ts'
export * from './document.ts'
export * from './progress.ts'
export * from './paste.ts'
export * from './question.ts'
export * from './tabs.ts'
export * from './welcome.ts'
export * from './wordmark.ts'
export * from './table.ts'

export { clipTuiLine, displayWidth, fitTuiText, layoutTuiInput, sanitizeTuiText, sliceTuiCells, wrapTuiLines }

export function createTuiState() {
  return {
    transcript: '',
    input: '',
    cursor: 0,
    lastFrame: [],
    history: [],
    draft: '',
    historyIndex: 0,
    scroll: 0,
    bottom: true,
    scrollDrag: null,
    busy: false,
    // 运行中提交的消息：默认排队，Ctrl+O 把输入或队首直接插进正在跑的一轮。
    queued: [],
    // 多行粘贴生成的临时文档：等 Enter 与输入框文字一起发送。
    pendingDocs: [],
    // 从剪贴板粘贴的图片：和输入框文字一起发送，最多 MAX_MEDIA_ATTACHMENTS 张。
    pendingMedia: [],
    permission: null,
    question: null,
    status: '',
    progress: null,
    width: 80,
    height: 24,
    startedAt: 0,
    activeTools: [],
    toolDetail: '',
    commands: [],
    runtime: null,
    suggestions: [],
    suggestIndex: 0,
    suggestOpen: false,
    picker: null,
    // 分步提问（如 /model 的 API Key）：正文不显示，密钥输入在 footer 掩码。
    readText: null,
    selectMode: false,
    selection: createTuiSelection(),
    mouseAvailable: true,
    printedStable: 0,
    printedBody: 0,
    printedTail: '',
    printedHeader: false,
    printedWidth: 0,
    printedHeight: 0,
    // 全屏模式把欢迎横幅当作滚动内容的首块（{ raw, text } 行）；document 模式不用。
    welcomeRows: null,
    // 多标签：null 表示单会话（document 模式永远如此），数组时只读描述符。
    tabs: null,
    activeTab: 0,
    // 最近一帧的时间戳：鼠标命中测试复用它，保证标签栏跨度与画出来的那一帧一致。
    drawAt: 0,
  }
}

export function appendTuiTranscript(state, text) {
  const MAX = 2_000_000
  const next = state.transcript + sanitizeTuiText(text)
  state.transcript = next.length > MAX ? next.slice(-MAX) : next
  return state
}

const TOOL_HINTS = {
  Read: input => input.file_path,
  Write: input => input.file_path,
  Edit: input => input.file_path,
  Glob: input => input.pattern,
  Grep: input => input.pattern,
  Bash: input => input.command,
  Task: input => input.description,
  Skill: input => input.name,
  TodoWrite: input => t('（{n} 项）', { n: input.todos?.length ?? 0 }),
  EnterWorktree: input => input.name,
}

export function summarizeToolInput(name, input: any = {}) {
  const hint = TOOL_HINTS[name]
  const value = hint ? hint(input) : (name.startsWith('mcp__') ? input.name : undefined) ?? input.file_path ?? input.pattern
  if (!value) return ''
  const text = sanitizeTuiText(value).replace(/\n/g, ' ').trim()
  return text.length > 90 ? `${text.slice(0, 89)}…` : text
}

export function diffTuiFrame(previous, next) {
  const changes = []
  const rows = Math.max(previous.length, next.length)
  for (let i = 0; i < rows; i++) {
    if (previous[i] !== next[i]) changes.push({ row: i + 1, text: next[i] ?? '' })
  }
  return changes
}
