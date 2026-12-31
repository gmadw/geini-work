// 界面语言（i18n）内核：TUI、Web 服务端与浏览器共用同一套语言状态与短语表。
// 约定：t('中文原文', vars) 的原文就是查表键；中文模式原样返回，英文模式查表替换。

import { UI_PHRASES } from './i18n-ui.ts'

export const LANGUAGES = ['zh', 'en']

const ALIASES = new Map([
  ['zh', 'zh'],
  ['zh-cn', 'zh'],
  ['zh-hans', 'zh'],
  ['chinese', 'zh'],
  ['中文', 'zh'],
  ['en', 'en'],
  ['en-us', 'en'],
  ['en-gb', 'en'],
  ['english', 'en'],
])

let current = 'zh'
const phrases = Object.create(null)

export function parseLanguage(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  return ALIASES.get(raw) ?? null
}

export function normalizeLanguage(value, fallback = 'zh') {
  return parseLanguage(value) ?? fallback
}

// 把系统 locale / LANG 值归到界面语言：zh_CN.UTF-8、zh-Hans、en_US:en、C/POSIX 等。
// 认不出返回 null，让调用方继续看下一个候选（Intl / 浏览器语言 / 兜底）。
export function languageFromLocaleTag(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return null
  const first = raw.split(':')[0].split('.')[0].split('@')[0].replace(/-/g, '_')
  if (/^zh(?:$|_)/.test(first) || first.includes('chinese') || first.includes('中文')) return 'zh'
  if (/^en(?:$|_)/.test(first) || first.includes('english')) return 'en'
  if (first === 'c' || first === 'posix') return 'en'
  return null
}

export function languageFromEnv(env: any = {}) {
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANG', 'LANGUAGE']) {
    const raw = String(env?.[key] ?? '').trim()
    if (!raw) continue
    for (const part of raw.split(':')) {
      const hit = languageFromLocaleTag(part)
      if (hit) return hit
    }
  }
  return null
}

export function getLanguage() {
  return current
}

export function setLanguage(next) {
  const parsed = parseLanguage(next)
  if (!parsed) throw new Error(`language must be one of: ${LANGUAGES.join(', ')}`)
  current = parsed
  return current
}

export function registerPhrases(map) {
  if (!map || typeof map !== 'object') return
  for (const [key, value] of Object.entries(map)) {
    if (typeof key === 'string' && typeof value === 'string') phrases[key] = value
  }
}

export function hasPhrase(key) {
  return Object.hasOwn(phrases, key)
}

export function translatePhrase(text) {
  const key = String(text ?? '')
  return Object.hasOwn(phrases, key) ? phrases[key] : key
}

export function translateText(text) {
  const key = String(text ?? '')
  if (current !== 'en') return key
  return translatePhrase(key)
}

export function t(zh, vars?) {
  let out = current === 'en' && Object.hasOwn(phrases, zh) ? phrases[zh] : String(zh)
  if (vars && typeof vars === 'object') {
    out = out.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match))
  }
  return out
}

registerPhrases(UI_PHRASES)

registerPhrases({
  // TUI / REPL 提问与权限确认
  '需要你决定': 'Your decision',
  '推荐': 'Recommended',
  '其他（自己输入）': 'Other (type your own)',
  '当前无人可问（非交互输入）：请自行决定最合理的方案，并在最终答复里写明所选方案与理由。':
    'No one to ask (non-interactive input): choose the most reasonable approach and state it with your reasoning in the final answer.',
  '输入 1-{count} 选择选项，直接写文字就是自定义答案，直接回车取消 > ':
    'Type 1-{count} to choose, type any text as a custom answer, or press Enter to cancel > ',

  // 状态栏与进度
  '输入不回显': 'Hidden input',
  '输入': 'Input',
  '等待确认': 'Waiting for confirmation',
  '思考下一步': 'Thinking',
  'Ctrl+O 插队': 'Ctrl+O interject',
  '排队 {n}. {text}{hint}': 'Queued {n}. {text}{hint}',
  '等你确认': 'Awaiting your approval',
  '正在执行 {running}': 'Running {running}',
  '运行中': 'Running',
  '顾问咨询中 · {elapsed} · 最长 {minutes}m，插话可中断':
    'Advisor consulting · {elapsed} · max {minutes}m, interject to interrupt',
  'Enter 排队{n} · Ctrl+O 插队': 'Enter queue{n} · Ctrl+O interject',
  '输入 · Enter 确认 · Esc 取消': 'Input · Enter confirm · Esc cancel',
  '输入不回显 · Enter 确认 · Esc 取消': 'Hidden input · Enter confirm · Esc cancel',
  '↑↓ 选择 · 1-4 直选 · Enter 确认 · Esc 取消': '↑↓ select · 1-4 pick · Enter confirm · Esc cancel',
  'Enter 提交 · Esc 返回选项': 'Enter submit · Esc back to options',

  // TUI 状态与提示
  '已排队 {n} 条 · Ctrl+O 插队': '{n} queued · Ctrl+O interject',
  '已插队 · 将在下一轮模型请求前送达': 'Interjected · delivered before the next model request',
  '正在读取剪贴板图片…': 'Reading image from clipboard…',
  '剪贴板里没有图片（先截图或复制一张图片，再按 Ctrl+V）':
    'No image on the clipboard (take a screenshot or copy an image, then press Ctrl+V)',
  '读取剪贴板图片失败：{error}': 'Failed to read image from clipboard: {error}',
  '每条消息最多附加 {n} 张图片': 'At most {n} images per message',
  '已附加图片：{name} · 按 Enter 发送': 'Image attached: {name} · Press Enter to send',
  '当前输入方式不支持粘贴图片：请在 TUI 中按 Ctrl+V，或在 Web 输入框直接粘贴。':
    'This input mode cannot paste images; use Ctrl+V in the TUI or paste into the Web composer.',
  '最多 {n} 个任务同时运行，先等其中一个结束': 'At most {n} tasks can run at once; wait for one to finish',
  '已取消当前标签这一轮 · 下一次发送会重建 Agent':
    'Cancelled this turn in the current tab · the Agent will be rebuilt on next send',
  '已中断当前轮（已输入内容与上下文保留），可继续输入。':
    'Interrupted the current turn (your input and context are preserved); you can keep typing.',
  '只剩一个标签，不能关闭': 'Only one tab left; it cannot be closed',
  '含顾问': 'incl. advisor',
  '第 {n} 项': 'Option {n}',
  'runTui 需要交互式 TTY；管道或 CI 请用 --no-tui 走 runRepl。':
    'runTui requires an interactive TTY; for pipes or CI use --no-tui to run the REPL.',
  '新会话 {id} · 工作目录 {cwd}': 'New session {id} · cwd {cwd}',
  '文档模式没有标签：/new 只在 --fullscreen 下新开标签；已按 /clear 语义新建会话 {id}（工作目录 {cwd}）':
    'Document mode has no tabs: /new only opens tabs under --fullscreen; created a new session with /clear semantics: {id} (cwd {cwd})',
  '已取消（仅影响当前标签）': 'Cancelled (this tab only)',
  '助理模式：只做编排，任务派发给项目与子 Agent。':
    'Assistant mode: orchestration only; tasks are dispatched to projects and sub-agents.',
  '未指定项目会话：可直接读取附件并生成 outputs 文件，复杂任务再派发子 Agent。':
    'Unassigned-project session: read attachments and write files under outputs/ directly; complex tasks are dispatched to sub-agents.',
  '未指定项目': 'No project specified',
  '未指定项目 · 点击选择目录': 'No project specified · Click to choose a directory',
  '新建未指定项目会话': 'New session without a project',
  '未指定项目的会话固定使用助理模式；先用 /cd <目录> 选择项目':
    'Sessions without a project always use assistant mode; run /cd <dir> to choose a project first',
  '用法：/new unassigned（不指定项目新建助理会话）':
    'Usage: /new unassigned (start an assistant session without a project)',
  '已新建未指定项目会话：{id}': 'Started an unassigned-project session: {id}',
  '模型已切换，但记录工作区默认模型失败：{error}':
    'Model switched, but recording the workspace default model failed: {error}',
  '朗读失败：{error}': 'Read-aloud failed: {error}',
  '已插话：下一次模型请求前送达，不打断当前请求':
    'Interjected: delivered before the next model request without interrupting the current one',
  '分步添加模型需要交互式 TUI：请在 TUI 里输入 /model，或打开 geini web 的「模型设置」→「添加模型」。':
    'Step-by-step model setup needs the interactive TUI: type /model in the TUI, or open geini web → Model settings → Add model.',
  '语音识别未配置（缺少：{missing}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。':
    'Speech recognition is not configured (missing: {missing}). Complete it in Model settings → Voice or the voice field in config.json.',
  '● 录音中… {seconds} 秒后自动结束，请开始说话':
    '● Recording… ends automatically after {seconds}s, start speaking',
  '没有识别到文字': 'No speech recognized',
  '✓ 已识别并填入输入框：{text}\n按 Enter 发送，或继续编辑。':
    '✓ Recognized and filled into the input: {text}\nPress Enter to send, or keep editing.',
  '✓ 识别结果：{text}': '✓ Recognized: {text}',
  '录音/识别失败：{error}': 'Recording/recognition failed: {error}',
  '未配置（缺少：{missing}）': 'Not configured (missing: {missing})',
  '自动朗读：{state} · 语音合成：{model}': 'Auto read-aloud: {state} · Speech synthesis: {model}',
  '开启': 'on',
  '关闭': 'off',
  '用法：/read on|off': 'Usage: /read on|off',
  '自动朗读已{state}，但写入配置失败：{error}': 'Auto read-aloud turned {state}, but saving config failed: {error}',
  '自动朗读已关闭。': 'Auto read-aloud is off.',
  '自动朗读已开启，但语音合成尚未配置（缺少：{missing}）；补全配置后新回复才会出声。':
    'Auto read-aloud is on, but speech synthesis is not configured (missing: {missing}); new replies will speak once it is complete.',
  '自动朗读已开启：每条新回复结束后会用 TTS 朗读（/read off 关闭）。':
    'Auto read-aloud is on: each new reply is spoken with TTS (/read off to stop).',
  '当前会话不支持目标恢复': 'This session does not support resuming goals',
  '（预算计数保留；如果仍受限，用 /goal clear 后重建目标）':
    ' (budget counters are preserved; if still limited, use /goal clear and recreate the goal)',
  '已恢复目标：{goal}{hint}': 'Goal resumed: {goal}{hint}',
  '未恢复目标（当前状态 {reason}）': 'Goal not resumed (current status: {reason})',
  '当前会话不支持目标清理': 'This session does not support clearing goals',
  '已清理目标（原状态 {previous}），可以重新创建': 'Goal cleared (was {previous}); you can create a new one',
  '用法：/goal [resume|clear]': 'Usage: /goal [resume|clear]',
  '候选 {id}': 'Candidate {id}',
  '接受并写入记忆': 'Accept and save to memory',
  '拒绝并停止注入': 'Reject and stop injecting',
  '先跳过': 'Skip for now',
  '已写入记忆': 'saved to memory',
  '已拒绝并停止注入': 'rejected and no longer injected',
  '用法：/memory compress [global|all]，缺省压缩项目记忆':
    'Usage: /memory compress [global|all]; defaults to project memory',
  '全局记忆': 'Global memory',
  '项目记忆': 'Project memory',
  '{label}：压缩失败：{error}': '{label}: compaction failed: {error}',
  '{label}：无需压缩': '{label}: nothing to compact',
  '{label}：{before} → {after} 条，备份 {backup}': '{label}: {before} → {after} entries, backup {backup}',
  '记忆压缩失败：{error}': 'Memory compaction failed: {error}',
  '用法：/insights [天数]，天数需要正整数，例如 /insights 30':
    'Usage: /insights [days]; days must be a positive integer, e.g. /insights 30',
  'insights 失败：{error}（可以先跑 geini insights 看完整报错）':
    'insights failed: {error} (run geini insights for the full error)',
  '顾问协作已开启：{model}（{provider} · {baseUrl}）。本会话的证据会发送到该端点；顾问只读，不改变工具权限。':
    'Advisor collaboration is on: {model} ({provider} · {baseUrl}). Evidence from this session goes to that endpoint; the advisor is read-only and does not change tool permissions.',
  '顾问协作已关闭；新会话默认也是关闭。': 'Advisor collaboration is off; new sessions also default to off.',
  '当前顾问模型：{model}\n{models}\n用法：/advisor model <登记名称>':
    'Current advisor model: {model}\n{models}\nUsage: /advisor model <registered name>',
  '(未选择)': '(none)',
  '(模型登记表为空)': '(model registry is empty)',
  '顾问模型已保存：{name}{hint}': 'Advisor model saved: {name}{hint}',
  '，当前会话继续开启': '; it stays on for this session',
  '；协作仍关闭，/advisor on 可开启': '; collaboration is still off, use /advisor on to enable it',
  '顾问 {model}：\n{rendered}': 'Advisor {model}:\n{rendered}',
  '顾问协作：{state} · 模型：{model}\n用法：/advisor on|off · /advisor model <登记名称> · /advisor <问题>':
    'Advisor collaboration: {state} · model: {model}\nUsage: /advisor on|off · /advisor model <registered name> · /advisor <question>',
  '顾问：{error}': 'Advisor: {error}',
  '用法：/assistant auto on|off（只委托方案选择与安全审查，不提升工具权限）':
    'Usage: /assistant auto on|off (delegates plan choice and safety review only; does not elevate tool permissions)',
  '全权代理切换失败：{error}': 'Failed to toggle full autonomy: {error}',
  '用法：/assistant [on|off|auto on|off]，不带参数就是切换助理模式':
    'Usage: /assistant [on|off|auto on|off]; without arguments toggles assistant mode',
  '助理模式切换失败：{error}': 'Failed to toggle assistant mode: {error}',
  '没有可读的会话文件。允许的目录：\n{roots}': 'No readable session files. Allowed roots:\n{roots}',
  '可读的会话（/session <路径> 读入上下文）：\n{recent}':
    'Readable sessions (use /session <path> to load into context):\n{recent}',
  '这个目录没有可读的会话文件（.jsonl / .md / .jsonl.zstd）：{path}':
    'No readable session files (.jsonl / .md / .jsonl.zstd) in this directory: {path}',
  '这个目录里的会话（/session <路径> 读入上下文）：\n{files}':
    'Sessions in this directory (use /session <path> to load into context):\n{files}',
  ' · session-recall 已开启': ' · session-recall enabled',
  ' · session-recall 未开启（{error}）': ' · session-recall disabled ({error})',
  '{total} 条发言，节选 {shown} 条{omitted}{mcp}': '{total} messages, excerpted {shown}{omitted}{mcp}',
  '（省略 {n} 条）': ' ({n} omitted)',
  '已写入本次会话上下文；接下来直接提问即可。':
    'Loaded into this session context; just ask your next question.',
  '简体中文': 'Interface language: 中文',
  'English': 'English',
  '切换界面语言': 'Switch interface language',
  '界面语言已切换为 English。': 'Interface language switched to English.',
  '界面语言已切换为中文。': '界面语言已切换为中文。',
  '当前界面语言：{lang} · 用法：/lang zh|en': 'Current interface language: {lang} · Usage: /lang zh|en',
  '未知语言：{value} · 用法：/lang zh|en': 'Unknown language: {value} · Usage: /lang zh|en',
  '切换语言失败：{error}': 'Failed to switch language: {error}',
  '请输入新分支名': 'Enter a new branch name',
  '分支名不能包含空白字符': 'Branch names cannot contain whitespace',
  '分支名不能以 - 开头': 'Branch names cannot start with -',
  '当前工作区不是 Git 仓库：请先在项目里运行 git init': 'This workspace is not a Git repository: run git init in the project first',
  '分支名不合法：{name}': 'Invalid branch name: {name}',
  '分支已存在：{name}': 'Branch already exists: {name}',
  '创建分支失败：{error}': 'Failed to create branch: {error}',
  '当前工作区不是 Git 仓库：{cwd}': 'This workspace is not a Git repository: {cwd}',
  '当前分支：{branch} · 用法：/branch <新分支名>': 'Current branch: {branch} · Usage: /branch <new branch name>',
  '已创建并切换到分支：{branch}': 'Created and switched to branch: {branch}',
  '分支 {branch}': 'branch {branch}',
  '当前工作区有任务在运行：等它结束再创建分支': 'A task is running in this workspace: wait for it to finish before creating a branch',
  '子目录 {count}': 'Subdirs {count}',
})