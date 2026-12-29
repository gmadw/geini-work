// Web 动态句子的正则翻译规则（带数字、模型名、路径的文案）。
import { getLanguage, hasPhrase, translatePhrase } from '../core/i18n.ts'
import { BRANCH_PATTERNS } from './i18n-branch.ts'
const PRICE_NAMES_EN = { 输入价: 'input price', 输出价: 'output price', 缓存价: 'cache price' }
const SLOT_EDGE_NAMES_EN = { 开始时间: 'start time', 结束时间: 'end time' }

// 思考档位走语境词条：默认/中/高/最高 与普通词同译，只有「关闭」要用 Off 而不是按钮的 Close。
function translateThinkingLevel(level) {
  const text = String(level ?? '').trim()
  const key = `thinking:${text}`
  return hasPhrase(key) ? translatePhrase(key) : translateEnglishCore(text)
}

// 顿号分隔的缺少项（接口地址、ASR 模型…）逐项翻译，保留原始顺序。
function translateList(raw) {
  return String(raw ?? '')
    .split('、')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => translateEnglishCore(item))
    .join(', ')
}

// 模型面板的思考请求说明：档位 + 实际发送参数（随模型族变化，用规则表翻）。
const THINKING_NOTE_HEAD = /^(默认|关闭|低|中|高|最高)：(.*)。$/
const THINKING_NOTE_RULES: any[] = [
  [/^不发思考参数，按模型默认$/, 'send no thinking parameters; use the model default'],
  [/^该模型始终思考，不支持思考开关、档位或预算$/, 'this model always thinks and accepts no thinking toggle, effort, or budget'],
  [/^发送 thinking\.type=disabled$/, 'send thinking.type=disabled'],
  [/^发送 enable_thinking=false$/, 'send enable_thinking=false'],
  [/^发送 reasoning_effort=(none|minimal|no_think)$/, 'send reasoning_effort=$1'],
  [/^发送 reasoning\.effort=none$/, 'send reasoning.effort=none'],
  [/^该模型始终思考，将按最低档 (.+) 发送$/, 'this model always thinks; sending the lowest effort $1'],
  [/^不发送思考参数，模型默认不思考$/, "send no thinking parameters; the model's default is off"],
  [/^adaptive thinking · output_config\.effort=(.+)（官方不公开 token 预算）$/, 'adaptive thinking · output_config.effort=$1 (official token budgets are not published)'],
  [/^thinking\.type=adaptive（官方不公开 token 预算）$/, 'thinking.type=adaptive (official token budgets are not published)'],
  [/^thinking\.type=enabled · keep=all（官方不公开 token 预算）$/, 'thinking.type=enabled · keep=all (official token budgets are not published)'],
  [/^thinking\.type=enabled（官方不公开 token 预算）$/, 'thinking.type=enabled (official token budgets are not published)'],
  [/^thinking\.type=enabled · output_config\.effort=(.+)（官方不公开 token 预算）$/, 'thinking.type=enabled · output_config.effort=$1 (official token budgets are not published)'],
  [/^thinking\.type=enabled( · clear_thinking=false)? · reasoning_effort=(.+)（官方不公开 token 预算）$/, 'thinking.type=enabled$1 · reasoning_effort=$2 (official token budgets are not published)'],
  [/^thinking\.budget_tokens=(\d+) tokens$/, 'thinking.budget_tokens=$1 tokens'],
  [/^enable_thinking=true · thinking_budget=(\d+) tokens（填写预算时不发送 reasoning_effort）$/, 'enable_thinking=true · thinking_budget=$1 tokens (reasoning_effort is omitted when a budget is set)'],
  [/^enable_thinking=true · reasoning_effort=(.+)（不发送固定 token 预算）$/, 'enable_thinking=true · reasoning_effort=$1 (no fixed token budget is sent)'],
  [/^reasoning\.effort=(.+)（官方不公开 token 预算）$/, 'reasoning.effort=$1 (official token budgets are not published)'],
  [/^reasoning_effort=(.+)（官方不公开 token 预算）$/, 'reasoning_effort=$1 (official token budgets are not published)'],
]

const THINKING_FOLD_RULES: any[] = [
  [/^该模型最高支持 (.+?)，按 (.+?) 发送 · /, (_, max, effort) => `this model tops out at ${max}; sending ${effort} · `],
  [/^未识别该模型的更高档位，按 (.+?) 保守发送 · /, (_, effort) => `no higher effort is confirmed for this model; conservatively sending ${effort} · `],
  [/^该模型把(.)档映射为 (.+?)，按 (.+?) 发送 · /, (_, level, effort, sent) => `this model folds the ${translateThinkingLevel(level)} level to ${effort}; sending ${sent} · `],
]

function translateThinkingNote(text) {
  const match = THINKING_NOTE_HEAD.exec(text)
  if (!match) return null
  let body = match[2]
  let prefix = ''
  for (const [pattern, render] of THINKING_FOLD_RULES) {
    const hit = pattern.exec(body)
    if (!hit) continue
    prefix = render(...hit)
    body = body.slice(hit[0].length)
    break
  }
  for (const [pattern, replacement] of THINKING_NOTE_RULES) {
    if (pattern.test(body)) {
      return `${translateThinkingLevel(match[1])}: ${prefix}${body.replace(pattern, replacement)}.`
    }
  }
  return null
}

export const WEB_PATTERNS = [
  // 定时任务：调度器说明、列表状态、时间格式
  [/^当前由本机 geini web 内置调度器触发（每 (\d+) 秒检查一次）；关掉 geini web 后任务不会触发。$/, 'Triggered by the local geini web built-in scheduler (checks every $1s); tasks will not trigger after geini web is closed.'],
  [/^当前由本机 geini web 内置调度器触发；关掉 geini web 后任务不会触发。$/, 'Triggered by the local geini web built-in scheduler; tasks will not trigger after geini web is closed.'],
  [/^上次运行：(.+) 失败$/, 'Last run: $1 failed'],
  [/^上次运行：(.+) 成功$/, 'Last run: $1 succeeded'],
  [/^上次 (.+) 失败$/, 'Last $1 failed'],
  [/^上次 (.+) 成功$/, 'Last $1 succeeded'],
  [/^已过期：原定 (.+) 触发，点补跑立刻跑一次$/, 'Expired: was scheduled for $1; click Run again to run now'],
  [/^(.+?) 还没有运行记录$/, '$1 has no run record yet'],
  [/^读不到 cron\.json：(.+)$/, 'Could not read cron.json: $1'],
  [/^(.+) 的 (\d+) 个任务将不再显示、也不能继续交互；完整记录仍会保留。确定归档？$/, (_, name, count) => `The ${count} task(s) in "${name}" will be hidden and can no longer be used; the full record is kept. Archive now?`],
  [/^归档后「(.+)」的 (\d+) 个任务将不再显示、也不能继续交互；完整记录仍会保留。确定归档？$/, (_, name, count) => `The ${count} task(s) in "${name}" will be hidden and can no longer be used; the full record is kept. Archive now?`],
  [/^确定删除工作区「(.+)」及其 (\d+) 个任务？此操作不可撤销。$/, (_, name, count) => `Delete workspace "${name}" and its ${count} task(s)? This cannot be undone.`],
  [/^运行时使用当前模型 · (.+)$/, 'Use current model at runtime · $1'],
  [/^(\d+) 日$/, 'Day $1'],
  [/^这条任务没有无人值守授权：触发时写文件与跑命令都会被拒绝。要放行且不改动任务内容，在终端运行 geini cron grant (.+) --allow-unattended bypassPermissions --mode bypassPermissions。$/, (_, id) => `This task has no unattended grant: writes and commands are denied when triggered. To grant without changing the task, run geini cron grant ${id} --allow-unattended bypassPermissions --mode bypassPermissions in a terminal.`],
  [/^每天 (\d{1,2}:\d{2})$/, 'Daily $1'],
  [/^每(周[一二三四五六日?]) (\d{1,2}:\d{2})$/, (_, day, time) => `Every ${translatePhrase(day)} at ${time}`],
  [/^每月 (\d+) 日 (\d{1,2}:\d{2})$/, 'Monthly on day $1 at $2'],
  [/^每 (\d+(?:\.\d+)?) 天$/, 'Every $1 days'],
  [/^每 (\d+(?:\.\d+)?) 小时$/, 'Every $1 hours'],
  [/^每 (\d+) 分钟$/, 'Every $1 min'],
  [/^(\d+)月(\d+)日 (\d{1,2}:\d{2}) 起一次$/, 'Once on $1/$2 at $3'],
  [/^(\d+)月(\d+)日 (\d{1,2}:\d{2})$/, '$1/$2 $3'],
  [/^今天 (\d{1,2}:\d{2})$/, 'Today $1'],
  [/^明天 (\d{1,2}:\d{2})$/, 'Tomorrow $1'],
  [/^(.+)：选择时间$/, (_, label) => `${translateEnglishCore(label)}: Select time`],
  [/^语音输入未就绪：缺少 (.+) · 点击打开语音设置$/, (_, gaps) => `Voice input not ready: missing ${translateList(gaps)} · Click to open voice settings`],
  [/^语音输入未就绪：缺少 (.+)$/, (_, gaps) => `Voice input not ready: missing ${translateList(gaps)}`],
  [/^语音识别未就绪：缺少 (.+)，已打开语音设置$/, (_, gaps) => `Speech recognition not ready: missing ${translateList(gaps)}; voice settings opened`],
  [/^语音朗读未就绪：缺少 (.+)，已打开语音设置$/, (_, gaps) => `Read-aloud not ready: missing ${translateList(gaps)}; voice settings opened`],
  [/^未就绪：缺少 (.+)$/, (_, gaps) => `Not ready: missing ${translateList(gaps)}`],
  [/^还缺少 (.+)，请到「模型设置 → 语音」补全$/, (_, gaps) => `Still missing ${translateList(gaps)}; complete it in Model settings → Voice`],
  [/^无法开始录音：(.+)$/, 'Could not start recording: $1'],
  [/^录音失败：(.+)$/, 'Recording failed: $1'],
  [/^语音识别失败：(.+)$/, 'Speech recognition failed: $1'],
  [/^朗读失败：(.+)$/, 'Read-aloud failed: $1'],
  [/^停止 (\d+:\d{2})$/, 'Stop $1'],
  [/^停止 (0:00)$/, 'Stop $1'],
  [/^语音输入：点击开始录音，再点一次结束并识别（\/mic · (\d+) 秒上限）$/, 'Voice input: click to record, click again to stop and transcribe (/mic · $1s max)'],

  // 模型设置 · 语音：配置摘要、保存结果与缺少项
  [/^(.+?) · 识别 (.+) · 合成 (.+?)(?:（(.+)）)? · 已就绪$/, (_, who, asr, tts, voice) => `${translateEnglishCore(who)} · ASR ${asr} · TTS ${tts}${voice ? ` (${voice})` : ''} · ready`],
  [/^(.+?) · 识别 (.+) · 合成 (.+?)(?:（(.+)）)? · 缺少：(.+)$/, (_, who, asr, tts, voice, missing) => `${translateEnglishCore(who)} · ASR ${asr} · TTS ${tts}${voice ? ` (${voice})` : ''} · missing: ${translateList(missing)}`],
  [/^已保存 · 仍缺少：(.+)$/, (_, missing) => `Saved · still missing: ${translateList(missing)}`],

  // 设置与通用顶栏
  [/^设置与权限：当前权限 (.+) · ACP · 模型设置$/, (_, mode) => `Settings & permissions: current mode ${translateEnglishCore(mode)} · ACP · Model settings`],
  [/^设置与权限：ACP · 模型设置 · 权限模式$/, 'Settings & permissions: ACP · Model settings · Permission mode'],
  [/^权限模式：(.+) · 点击切换$/, (_, mode) => `Permission mode: ${translateEnglishCore(mode)} · Click to switch`],
  [/^权限模式：(.+)$/, (_, mode) => `Permission mode: ${translateEnglishCore(mode)}`],
  [/^模型设置 · 当前：(.+?) · 点击查看现有模型，或添加一个$/, (_, name) => `Model settings · Current: ${translateEnglishCore(name)} · Click to view existing models or add one`],
  [/^模型设置 · 当前：(.+)$/, (_, name) => `Model settings · Current: ${translateEnglishCore(name)}`],
  [/^(.+) · 点击展开助理与全权代理$/, (_, summary) => `${translateEnglishCore(summary)} · Click to expand assistant & full autonomy`],
  [/^(.+) · 未连接 · 打开后自动连接$/, (_, head) => `${translatePhrase(head)} · Not connected · connects automatically when enabled`],
  [/^(.+) · (\d+) 个工具$/, (_, head, count) => `${translatePhrase(head)} · ${count} tools`],
  [/^OpenAI 兼容 · (.+)$/, 'OpenAI compatible · $1'],
  [/^Anthropic 兼容 · (.+)$/, 'Anthropic compatible · $1'],
  [/^在文件管理器中打开 (.+)$/, 'Open $1 in file manager'],
  [/^点击新建工作区 · (.+)$/, 'Click to create a workspace · $1'],
  [/^产出与扩展 · (.+)$/, 'Output & extensions · $1'],
  [/^已用默认程序打开：(.+)$/, 'Opened with default app: $1'],
  [/^已打开 (.+)$/, 'Opened $1'],
  [/^正在接收 (.+) 个文件…$/, 'Receiving $1 files…'],
  [/^已收到 (.+)，点「确定安装」继续。$/, 'Received $1; click "Confirm install" to continue.'],
  [/^还有 (\d+) 条未显示$/, '$1 more not shown'],
  [/^安全审查拦下 (\d+) 处高风险：取消勾选「安全审查」后可仍然安装。$/, 'Safety review blocked $1 high-risk item(s): uncheck "Safety review" to install anyway.'],
  [/^审查有 (\d+) 条提醒，确认无误后点「确认安装」。$/, 'Review found $1 warning(s); click "Confirm install" when ready.'],
  [/^审查通过（(\d+) 个文件），点「确认安装」写入。$/, 'Review passed ($1 files); click "Confirm install" to write.'],
  [/^已添加技能 (.+)，但没能开启：(.+)$/, 'Added skill $1, but could not enable it: $2'],
  [/^已添加技能 (.+)（(\d+) 条审查提醒）$/, 'Added skill $1 ($2 review warnings)'],
  [/^已添加技能 (.+)$/, 'Added skill $1'],
  [/^已添加 MCP (.+)，打开开关后连接$/, 'Added MCP $1; turn on its switch to connect'],
  [/^正在接收 (\d+) 个文件…$/, 'Receiving $1 files…'],
  [/^没能读到技能与 MCP：(.+)$/, 'Could not load skills & MCP: $1'],
  [/^读取来源失败：(.+)$/, 'Failed to read source: $1'],
  [/^拖入失败：(.+)$/, 'Drop failed: $1'],
  [/^审查失败：(.+)$/, 'Review failed: $1'],
  [/^安装失败：(.+)$/, 'Install failed: $1'],
  [/^添加失败：(.+)$/, 'Add failed: $1'],
  [/^切换失败：(.+)$/, 'Switch failed: $1'],
  [/^开启技能 (.+)$/, 'Enable skill $1'],
  [/^关闭技能 (.+)$/, 'Disable skill $1'],
  [/^开启MCP (.+)$/, 'Enable MCP $1'],
  [/^关闭MCP (.+)$/, 'Disable MCP $1'],
  [/^(.+) · (\d+) 个文件 · (.+)$/, '$1 · $2 files · $3'],
  [/^不支持预览(?:这种)?格式：这是二进制或特殊格式文件，可用默认程序打开。$/, 'Preview not supported for this format: binary or special files can be opened with the default app.'],
  [/^正在编辑 (.+)：改完「保存并应用」覆盖它。$/, 'Editing $1: click "Save and apply" to overwrite it.'],
  [/^正在编辑 (.+)：改完「保存这条」覆盖它。$/, 'Editing $1: click "Save runner" to overwrite it.'],
  [/^已填入 (.+) 的接口地址（(.+)）。$/, 'Filled in the base URL for $1 ($2).'],
  [/^已切换为 (.+)：端点、模型与音色已清空，留空即使用预设；保存后生效。$/, 'Switched to $1: endpoint, models, and voices were cleared; leave empty to use the preset. Takes effect after saving.'],
  [/^配置文件：(.+)$/, 'Config file: $1'],
  [/^发现 (\d+) 个模型（(\d+) 个带上下文长度，点一行自动填入）· 点一行填入$/, 'Found $1 models ($2 with context length; click a row to auto-fill) · Click a row to fill in'],
  [/^发现 (\d+) 个模型 · 点一行填入$/, 'Found $1 models · click a row to fill in'],
  [/^写入 (.+)，与终端共用。$/, 'Written to $1 and shared with the terminal.'],
  [/^(\d+) 条 runner · 点一行编辑$/, '$1 runners · click a row to edit'],
  [/^(.+) 已停用$/, '$1 disabled'],
  [/^(.+) 已启用$/, '$1 enabled'],
  [/^再点一次删除 (.+)。$/, 'Click again to delete $1.'],
  [/^再点一次删除 (.+)$/, 'Click again to delete $1'],
  [/^已移除 (.+)$/, 'Removed $1'],
  [/^已保存 (.+)$/, 'Saved $1'],
  [/^已更新 (.+)$/, 'Updated $1'],
  [/^已添加 (.+)$/, 'Added $1'],
  [/^环境变量这一行看不懂：「(.+)」，要写成 KEY=VALUE。$/, 'Cannot parse environment line "$1"; use KEY=VALUE.'],
  [/^下一轮使用：(.+)$/, 'Next turn uses: $1'],
  [/^模型已切换：(.+)$/, 'Model switched: $1'],
  [/^仍缺少 (.+)，请到「模型设置 → 语音」补全$/, (_, missing) => `Still missing ${translateList(missing)}; complete it in Model settings → Voice`],
  [/^(.+) · 已就绪$/, (_, who) => `${translateEnglishCore(who)} · ready`],
  [/^(.+) · 缺少：(.+)$/, (_, who, missing) => `${translateEnglishCore(who)} · missing: ${translateList(missing)}`],
  [/^已选择 (.+) · 上下文长度已填入 (\d+)$/, 'Selected $1 · context length filled in ($2)'],
  [/^已选择 (.+)$/, 'Selected $1'],
  [/^沿用同源主模型密钥；留空不修改$/, 'Reusing same-host main model key; leave empty to keep unchanged'],
  [/^沿用环境变量密钥；留空不修改$/, 'Reusing environment variable key; leave empty to keep unchanged'],
  [/^上传失败：(.+) — (.+)$/, 'Upload failed: $1 — $2'],
  [/^粘贴内容已转为临时文档：(.+)$/, 'Pasted content saved as a temp document: $1'],
  [/^保存粘贴内容失败：(.+)$/, 'Failed to save pasted content: $1'],
  [/^已附上技能：(.+)$/, 'Attached skill: $1'],
  [/^已附上 MCP：(.+)$/, 'Attached MCP: $1'],
  [/^已读入会话：(.+?)（(\d+) 条，节选 (\d+) 条）$/, 'Loaded session: $1 ($2 messages, excerpted $3)'],
  [/^已读入会话：(.+)$/, 'Loaded session: $1'],
  [/^已附上文件夹：(.+?)（副本）$/, 'Attached folder: $1 (copy)'],
  [/^已附上文件夹：(.+?)（只读）$/, 'Attached folder: $1 (read-only)'],
  [/^已附上文件夹：(.+)$/, 'Attached folder: $1'],
  [/^已附上文件：(.+)$/, 'Attached file: $1'],
  [/^「(.+)」已经附上了$/, '"$1" is already attached'],
  [/^已附加：(.+)$/, 'Attached: $1'],
  [/^正在上传 (\d+) 个$/, 'Uploading $1'],
  [/^(\d+) 个文件$/, '$1 files'],
  [/^(\d+) 个匹配会话$/, '$1 matching chats'],
  [/^(\d+) 个工具$/, '$1 tools'],
  [/^(\d+) 个 · 回车切换$/, '$1 items · Enter to switch'],
  [/^(\d+) 个 · 回车执行 · Tab 补全$/, '$1 items · Enter to run · Tab to complete'],
  [/^(\d+) 个 · ↑↓ 选择$/, '$1 items · ↑↓ select'],
  [/^(\d+) 个目录 · (.+)$/, '$1 directories · $2'],
  [/^(\d+) 个子目录$/, '$1 subdirectories'],
  [/^(\d+) 份会话$/, '$1 chats'],
  [/^(\d+)\/(\d+) 台已连接 · 点选指定（未连接的会在发送后自动连接）$/, '$1/$2 connected · click to select (disconnected ones connect after sending)'],
  [/^(\d+)\/(\d+) 台已连接$/, '$1/$2 connected'],
  [/^(\d+)\/(\d+) 个已开启 · (.+)$/, '$1/$2 enabled · $3'],
  [/^(\d+) 条发言，节选 (\d+) 条（省略 (\d+) 条）$/, '$1 messages, excerpted $2 ($3 omitted)'],
  [/^(\d+) 条发言，节选 (\d+) 条$/, '$1 messages, excerpted $2'],
  [/^节选 (\d+)\/(\d+)$/, 'Excerpt $1/$2'],
  // 上传/文件夹统计与附件说明（放在「N 个 · …」兜底规则之前，避免只翻掉前半段）
  [/^(.+)，超出 (.+)。改用只读引用，或选一个更小的目录。$/, (_, size, budget) => `${translateEnglishCore(size)}, over ${translateEnglishCore(budget)}. Use a read-only reference or choose a smaller folder.`],
  [/^(.+)／(.+) · 跳过 (.+)$/, (_, size, budget, skipped) => `${translateEnglishCore(size)} / ${translateEnglishCore(budget)} · skipped ${skipped}`],
  [/^(.+)／(.+)$/, (_, size, budget) => `${translateEnglishCore(size)} / ${translateEnglishCore(budget)}`],
  [/^上限 (.+?) 个 · (.+)$/, 'Limit $1 items · $2'],
  [/^(.+) 单个文件上限 25 MiB，多选可以一次传完。$/, (_, detail) => `${translateEnglishCore(detail)} Up to 25 MiB per file; select multiple files to upload them together.`],
  [/^(\d+) 份会话(?: · (\d+) 个目录)? · 点选后把节选写进本次对话$/, (_, chats, dirs) => `${chats} chats${dirs ? ` · ${dirs} directories` : ''} · Click to insert an excerpt into this chat`],
  [/^没有匹配的子目录 · (.+)$/, 'No matching subdirectories · $1'],
  [/^([\d,]+) 个 · (.+)$/, (_, count, rest) => `${count} items · ${translateEnglishCore(rest)}`],
  [/^(\d+) 条 · (.+)$/, (_, count, rest) => `${count} · ${translateEnglishCore(rest)}`],
  [/^已排队 (\d+) 条 · Ctrl\+O 插队$/, '$1 queued · Ctrl+O interject'],
  [/^排队 (\d+)\. (.+)$/, 'Queued $1. $2'],
  [/^已结束 · (\d+) 次报错$/, 'Finished · $1 error(s)'],
  [/^正在执行 (.+)$/, 'Running $1'],
  [/^正在思考 (.+)$/, 'Thinking $1'],
  [/^咨询中 · (\d+)s$/, 'Consulting · $1s'],
  [/^顾问咨询中；最长 (\d+) 分钟，插话可中断$/, 'Advisor consulting; max $1 min, interject to interrupt'],
  [/^顾问 (.+) · (.+)$/, 'Advisor $1 · $2'],
  [/^顾问 (.+)$/, 'Advisor $1'],
  [/^输入 (\d+) tok$/, 'Input $1 tok'],
  [/^输出 (\d+) tok$/, 'Output $1 tok'],
  [/^费用 (.+)$/, 'Cost $1'],
  [/^耗时 (.+) 秒$/, 'Time $1 s'],
  [/^(\d+) 个输出词元 \/ (.+)$/, '$1 output tokens / $2'],
  [/^本会话累计输入 (.+)（其中缓存读取 (.+)）(.*)$/, (_, inp, cache, rest) => `Session input ${inp} (cache read ${cache})${rest ? translateEnglishCore(rest) : ''}`],
  [/^本会话累计输出 (.+)(.*)$/, (_, out, rest) => `Session output ${out}${rest ? translateEnglishCore(rest) : ''}`],
  [/^缓存读取 (.+) \/ 总输入 (.+)$/, 'Cache read $1 / total input $2'],
  [/^本会话累计费用（按配置单价估算(.*)）$/, (_, rest) => `Session total cost (estimated from configured prices${rest ? translateEnglishCore(rest) : ''})`],
  [/^；其中顾问 (.+)$/, '; advisor $1'],
  [/^（含顾问 (.+)）$/, ' (incl. advisor $1)'],
  [/^（其中缓存读取 (.+)）$/, ' (incl. cache read $1)'],
  [/^模型：(.+) · 思考 (.+) · 顾问 (.+)$/, (_, model, think, advisor) => `Model: ${model} · Thinking: ${translateThinkingLevel(think)} · Advisor ${translateEnglishCore(advisor)}`],
  [/^模型：(.+) · 点击切换$/, (_, model) => `Model: ${translateEnglishCore(model).replace(/（/g, ' (').replace(/）/g, ')')} · Click to switch`],
  [/^模型：(.+)（(.+)）$/, 'Model: $1 ($2)'],
  [/^思考强度：(.+) · 点击切换$/, (_, level) => `Thinking effort: ${translateThinkingLevel(level)} · Click to switch`],
  [/^思考强度：(.+)$/, (_, level) => `Thinking effort: ${translateThinkingLevel(level)}`],
  [/^下一轮思考强度：(.+)$/, (_, level) => `Next turn thinking effort: ${translateThinkingLevel(level)}`],
  [/^顾问：(.+) · 证据发送到 (.+?) · 点击更换或关闭$/, 'Advisor: $1 · evidence sent to $2 · click to change or disable'],
  [/^顾问：(.+)$/, 'Advisor: $1'],
  [/^顾问已开启：(.+) · 证据发送到 (.+?) · 下一轮生效$/, 'Advisor on: $1 · evidence sent to $2 · takes effect next turn'],
  [/^顾问已开启：(.+) · 证据发送到 (.+)$/, 'Advisor on: $1 · evidence sent to $2'],
  [/^点击切换到 (.+)$/, 'Switch to $1'],
  [/^思考 (.+)$/, (_, level) => `Thinking: ${translateThinkingLevel(level)}`],
  // 模型设置：空闲时段多段的标签、输入框说明与校验提示
  [/^空闲时段(输入价|输出价|缓存价)$/, (_, price) => `Off-peak ${PRICE_NAMES_EN[price]}`],
  [/^第 (\d+) 段空闲时段$/, 'Off-peak slot $1'],
  [/^第 (\d+) 段空闲时段(开始时间|结束时间)$/, (_, n, edge) => `Off-peak slot ${n} ${SLOT_EDGE_NAMES_EN[edge]}`],
  [/^第 (\d+) 段空闲时段(输入价|输出价|缓存价)$/, (_, n, price) => `Off-peak slot ${n} ${PRICE_NAMES_EN[price]}`],
  [/^(.+?)必须是正整数（留空则用默认值）$/, (_, label) => `${translateEnglishCore(label)} must be a positive integer (leave empty to use the default)`],
  [/^(.+?)必须是非负数（每百万 token 单价）$/, (_, label) => `${translateEnglishCore(label)} must be a non-negative number (price per million tokens)`],
  [/^(.+?)必须是 HH:MM，例如 00:30$/, (_, label) => `${translateEnglishCore(label)} must be HH:MM, e.g. 00:30`],
  [/^(.+?)必须是对象$/, (_, label) => `${translateEnglishCore(label)} must be an object`],
  [/^(.+?)的开始与结束不能相同$/, (_, label) => `${translateEnglishCore(label)} start and end times cannot be the same`],
  [/^时段 (\d+)$/, 'Slot $1'],
  [/^删除时段 (\d+)$/, 'Remove slot $1'],
  [/^时段 (\d+) (开始时间|结束时间)$/, (_, n, edge) => `Slot ${n} ${SLOT_EDGE_NAMES_EN[edge]}`],
  [/^时段 (\d+) (输入价|输出价|缓存价)$/, (_, n, price) => `Slot ${n} ${PRICE_NAMES_EN[price]}`],
  [/^时段 (\d+) 的开始与结束不能相同。$/, (_, n) => `Slot ${n} start and end times cannot be the same.`],
  [/^时段 (\d+) 与时段 (\d+) 的时间相同：重叠时只有先列出的那段生效，改一下时间或合并这两段。$/, (_, a, b) => `Slots ${a} and ${b} have the same time: when slots overlap, only the one listed first applies. Change one of the times or merge the slots.`],
  [/^(.+?)必须是正整数，留空则用默认值。$/, (_, label) => `${translateEnglishCore(label)} must be a positive integer; leave empty to use the default.`],
  [/^思考预算不能小于 (\d+)。$/, 'Thinking budget cannot be less than $1.'],
  [/^思考预算不能超过 (\d+)。$/, 'Thinking budget cannot exceed $1.'],
  [/^(.+?)必须是非负数。$/, (_, label) => `${translateEnglishCore(label)} must be a non-negative number.`],
  [/^已经在用 (.+)。$/, 'Already using $1.'],
  [/^正在切换到 (.+)…$/, 'Switching to $1…'],
  [/^已切换到 (.+)$/, 'Switched to $1'],
  [/^(\d+) 条模型 · 点一行切换$/, '$1 models · click a row to switch'],
  [/^模型：(.+)$/, 'Model: $1'],
  [/^工具：(.+)$/, 'Tools: $1'],
  [/^项目：(.+)$/, 'Project: $1'],
  [/^工作区：(.+)$/, 'Workspace: $1'],
  [/^会话文件：(.+)$/, 'Session file: $1'],
  [/^工作目录：(.+)$/, 'Working directory: $1'],
  [/^候选 (.+)$/, 'Candidate $1'],
  [/^第 (\d+) 项$/, 'Option $1'],
  [/^已恢复 (\d+) 条消息$/, 'Restored $1 messages'],
  [/^（临时文档：(.+)）$/, (_, names) => `(Temp documents: ${names.split('、').join(', ')})`],
  [/^（已附加 (\d+) 项）$/, '($1 attachments)'],
  ...BRANCH_PATTERNS,
  [/^已排队，当前任务结束后自动发送$/, 'Queued; will send after the current task'],
  [/^已附加 (\d+) 项多媒体文件$/, '$1 multimodal files attached'],
  [/^多媒体附件：(.+)$/, 'Multimodal attachments: $1'],
  [/^定时任务已?(保存|创建)成功$/, 'Scheduled task saved'],
  [/^已删除定时任务：(.+)$/, 'Scheduled task deleted: $1'],
  [/^已补跑：(.+)$/, 'Run again: $1'],
  [/^截止 (.+)$/, 'Deadline $1'],
  [/^工作区 (.+)$/, 'Workspace $1'],
  [/^模型 (.+)$/, 'Model $1'],
  [/^查看「(.+)」的会话记录$/, 'View chat record for "$1"'],
  [/^「(.+)」还没有会话记录，运行一次后再点这里查看$/, '"$1" has no chat record yet; run once and click here to view'],
  [/^补跑 (.+)$/, 'Run again $1'],
  [/^编辑 (.+)$/, 'Edit $1'],
  [/^删除 (.+)$/, 'Delete $1'],
  [/^切换到(.+)$/, 'Switch to $1'],
  [/^转到 (.+)$/, 'Go to $1'],
  [/^打开 (.+)$/, 'Open $1'],
  [/^删除这条排队消息$/, 'Delete this queued message'],
  [/^跳到第 (\d+) 个问题：(.+)$/, 'Jump to question $1: $2'],
  [/^（已附加 (\d+) 项多媒体文件）$/, '($1 multimodal files attached)'],
  [/^已在新任务中打开 (.+)$/, 'Opened in a new chat at $1'],
  [/^可读会话 · (\d+)$/, 'Readable sessions · $1'],
  [/^会话目录 · (\d+) 份$/, 'Session directory · $1 chats'],
  [/^会话已读入 · (\d+) 条发言（节选 (\d+) 条）$/, 'Session loaded · $1 messages (excerpted $2)'],
  [/^归档 · (.+)$/, 'Archive · $1'],
  [/^不支持的看板操作 "(.+)"：可选 cancel \/ retry \/ continue \/ merge$/, 'Unsupported board action "$1": valid actions are cancel / retry / continue / merge'],
  [/^会话 id「(.+)」不合法$/, 'Invalid session id "$1"'],
  [/^(.+) · (\d+) 条 · ([\s\S]+)$/, (_, title, count, rest) => `${translateEnglishCore(title)} · ${count} messages · ${rest}`],
  [/^(.+) · (\d+) 条\s+([\s\S]+)$/, (_, title, count, rest) => `${translateEnglishCore(title)} · ${count} messages ${rest}`],
  [/^(.+) · (\d+) 条$/, (_, title, count) => `${translateEnglishCore(title)} · ${count} messages`],
  [/^(\d+(?:\.\d+)?) 毫秒$/, '$1 ms'],
  [/^(\d+(?:\.\d+)?) 秒$/, '$1 s'],
  [/^(\d+) 帧$/, '$1 frames'],
  [/^(\d+) 像素$/, '$1 px'],
  [/^(\d+)\/(\d+) 轮$/, '$1/$2 turns'],
  [/^(.+) · 模型未知$/, (_, left) => `${translateEnglishCore(left)} · Unknown model`],
  [/^未知工作区 · (.+)$/, 'Unknown workspace · $1'],
  [/^当前工作区 · (.+)$/, 'Current workspace · $1'],
  [/^本轮结束：(\d+) 轮 · (.+)$/, 'Turn ended: $1 rounds · $2'],
  [/^失败 · (.+)$/, 'Failed · $1'],
  [/^第 (\d+) 轮 ·\s*(.*)$/, (_, n, rest) => (rest ? `Turn ${n} · ${rest}` : `Turn ${n}`)],
  [/^第 (\d+) 轮$/, 'Turn $1'],
  [/^(\d+) 帧$/, (_, n) => (n === '1' ? '1 frame' : `${n} frames`)],
  [/^会话 (.+)$/, 'Session $1'],
  [/^注入 (\d+) 段 · (.+) tok$/, 'Injected $1 sections · $2 tok'],
  [/^长期记忆 (\d+) 条（已截断）$/, 'Long-term memory $1 entries (truncated)'],
  [/^长期记忆 (\d+) 条$/, 'Long-term memory $1 entries'],
  [/^~(.+) → ~(.+) tok · 摘要 (\d+) 条$/, (_, before, after, count) => `~${before} → ~${after} tok · summary ${count} entries`],
  [/^孤立结果：(.+) · 失败$/, 'Orphan result: $1 · failed'],
  [/^孤立结果：(.+) · ok$/, 'Orphan result: $1 · ok'],
  [/^移除会话根目录 (.+)$/, 'Remove session root $1'],
  [/^移除根目录 (.+)$/, 'Remove root $1'],
  [/^移除 (.+)$/, 'Remove $1'],
  [/^(\d+) 份会话(.*)$/, (_, count, rest) => `${count} chats${rest ? translateEnglishCore(rest) : ''}`],
  [/^(\d+) 条 · (.+)$/, (_, count, rest) => `${count} · ${translateEnglishCore(rest)}`],
  // 输入区、附件与状态提示的动态文案
  [/^接入运行中的任务失败：(.+)，可再次点这个会话重试$/, (_, msg) => `Failed to attach to the running task: ${translateEnglishCore(msg)}; click this chat again to retry`],
  [/^连接中断且自动重连失败：(.+)，请稍后重试$/, (_, msg) => `Connection lost and automatic reconnect failed: ${translateEnglishCore(msg)}; please try again later`],
  [/^已切换到会话原工作区：(.+)$/, "Switched to the chat's original workspace: $1"],
  [/^session-recall 未开启：(.+)$/, (_, msg) => `session-recall is not enabled: ${translateEnglishCore(msg)}`],
  [/^这个目录已经在白名单里：(.+)$/, 'This directory is already in the allowlist: $1'],
  [/^命令列表没加载出来：(.+) · 重启 geini web 后刷新页面$/, (_, msg) => `Failed to load commands: ${translateEnglishCore(msg)} · Restart geini web and refresh the page`],
  [/^已切换会话，原会话临时文档保存失败（(.+)），原文未写入当前输入框$/, (_, msg) => `Chat switched; failed to save the temp document in the original chat (${msg}); the text was not inserted into the current input box`],
  [/^临时文档保存失败：(.+)，内容已放回输入框$/, (_, msg) => `Failed to save the temp document: ${msg}; the content was put back in the input box`],
  [/^内容较长，已转为临时文档 (.+)（(\d+) 行），按 Enter 发送$/, 'Content is long; converted to temp document $1 ($2 lines). Press Enter to send'],
  [/^(\d+) 行$/, '$1 lines'],
  [/^(.+)（(\d+) 行 · (\d+) 字）$/, '$1 ($2 lines · $3 chars)'],
  [/^(\d+) 个工具（\/mcp all 看全部，\/mcp on <名字> 开启）$/, '$1 tools (/mcp all to see all, /mcp on <name> to enable)'],
  [/^技能 · (\d+)\/(\d+) 个已开启$/, 'Skills · $1/$2 enabled'],
  [/^技能 · (.+)$/, (_, name) => `Skills · ${translateEnglishCore(name)}`],
  [/^插件 · (\d+) 个$/, 'Plugins · $1'],
  // 模型设置、预览与网格
  [/^(.+) 还没有登记预设地址，直接手填即可。$/, (_, name) => `${translateEnglishCore(name)} has no preset endpoints yet; fill it in manually.`],
  [/^(.+) · 上下文长度 (\d+)$/, '$1 · context length $2'],
  [/^显示名称不要超过 (\d+) 个字符（当前 (\d+) 个）；请缩短后再保存。$/, 'Display name must be at most $1 characters (currently $2); shorten it before saving.'],
  [/^(.+)：由 mermaid 生成$/, '$1: generated by mermaid'],
  [/^不支持预览 (.+) 格式：这是二进制或特殊格式文件，可用默认程序打开。$/, 'Preview not supported for $1 files: this is a binary or special format file; open it with the default app.'],
  [/^(.+) · 只显示前 512 KB · 未高亮$/, (_, left) => `${left} · showing first 512 KB only · not highlighted`],
  [/^(.+) · 只显示前 512 KB$/, (_, left) => `${left} · showing first 512 KB only`],
  [/^(.+) · 未高亮$/, (_, left) => `${left} · not highlighted`],
  [/^已跳过 (\d+) 张超过 (\d+) MiB 上限的图片（未上传）$/, 'Skipped $1 image(s) over the $2 MiB limit (not uploaded)'],
  [/^每条消息最多附加 (\d+) 张图片，已忽略超出的 (\d+) 张$/, 'At most $1 images per message; ignored the extra $2'],
  [/^粘贴图片上传失败：(.+)$/, (_, msg) => `Failed to upload pasted image: ${msg}`],
  // 服务端错误消息
  [/^API 类型必须是以下值之一：(.+)$/, 'API type must be one of: $1'],
  [/^思考模式必须是以下值之一：(.+)$/, 'Thinking mode must be one of: $1'],
  [/^思考强度必须是以下值之一：(.+)$/, 'Thinking effort must be one of: $1'],
  [/^配置已保存，但同步模型登记表失败：(.+)$/, (_, msg) => `Configuration saved, but syncing the model registry failed: ${msg}`],
  [/^找不到定时任务 (.+)$/, 'Scheduled task not found: $1'],
  [/^找不到会话 (.+)$/, 'Chat not found: $1'],
  [/^绑定的会话 (.+) 不在所选工作区里：请改回原工作区，或打开「每次运行时都开启新会话」后再保存$/, 'The bound chat $1 is not in the selected workspace: switch back to its original workspace, or turn on "Start a new chat on every run" before saving'],
  [/^登记表里没有名为「(.+)」的模型$/, 'No model named "$1" in the registry'],
  [/^子目录最多 (\d+) 个：请先移除不再需要的子目录$/, 'At most $1 subdirectories: remove unneeded ones first'],
  [/^正在运行 (.+)$/, 'Running $1'],
  [/^目标自动续跑 (\d+)\/(\d+)$/, 'Goal auto-continuing $1/$2'],
  [/^排队中的消息最多 (\d+) 条，先等几条发出去$/, 'At most $1 queued messages; wait for some to be sent first'],
  [/^同时运行的任务最多 (\d+) 个，先等其中一个结束$/, 'At most $1 tasks can run at once; wait for one to finish'],
]
function applyPatterns(text) {
  const thinkingNote = translateThinkingNote(text)
  if (thinkingNote) return thinkingNote
  for (const [pattern, replacement] of WEB_PATTERNS) {
    if (pattern.test(text)) return text.replace(pattern, replacement)
  }
  const colon = /^([^：]{1,28})：([\s\S]*)$/.exec(text)
  if (colon) {
    const left = translatePhrase(colon[1])
    if (left !== colon[1]) {
      const tail = colon[2]
      const right = translateEnglishCore(tail)
      return `${left}: ${right === tail ? tail : right}`
    }
  }
  return text
}

export function translateEnglishCore(core) {
  const exact = translatePhrase(core)
  if (exact !== core) return exact
  return applyPatterns(core)
}

export function translateWebText(text) {
  if (getLanguage() !== 'en') return String(text ?? '')
  const raw = String(text ?? '')
  return translateEnglishCore(raw)
}
