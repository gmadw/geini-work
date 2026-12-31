import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { collectProfileFacts } from './user-profile-facts.ts'
import { readTextFile } from './text-file.ts'
import {
  RECENT_AT,
  RECENT_BEGIN,
  RECENT_DAYS,
  RECENT_END,
  applyRecentBlock,
  collectRecentActivity,
  renderRecentBlock,
} from './user-profile-recent.ts'

// 用户档案跟着用户走：放在 ~/.geini 下，而不是工作区。
export const PROFILE_FILE = 'USER.md'
export const BLOCK_BEGIN = '<!-- geini:profile:begin -->'
export const BLOCK_END = '<!-- geini:profile:end -->'

// 采集逻辑在 user-profile-facts.ts；这里只负责渲染与落盘。
export { collectProfileFacts, probeToolchain } from './user-profile-facts.ts'
export { RECENT_AT, RECENT_BEGIN, RECENT_END, collectRecentActivity, renderRecentBlock, applyRecentBlock } from './user-profile-recent.ts'

export function userProfilePath() {
  return geiniPath(PROFILE_FILE)
}

function tile(title, lines) {
  if (lines.length === 0) return []
  return [`## ${title}`, ...lines, '']
}

function shortHome(value, home) {
  const text = String(value)
  return home && text.toLowerCase().startsWith(home.toLowerCase())
    ? `~${text.slice(home.length)}`
    : text
}

function listOf(items, limit) {
  if (!items || items.length === 0) return '无'
  const shown = items.slice(0, limit).join(', ')
  return items.length > limit ? `${shown}, …（共 ${items.length} 项）` : shown
}

export function renderProfile(facts) {
  const { host, toolchain, wsl, geini, usage, workspaces } = facts
  const day = facts.generatedAt.slice(0, 10)
  const lines = [
    BLOCK_BEGIN,
    `> 本段由 geini 于 ${day} 按本机实测生成：宿主探测、工具版本探测、\`~/.geini\` 配置、工作区清单、历史会话记录。`,
    '> 没有实测依据的内容不写；重新生成用 `geini profile`，只替换本段，段外的手写内容保留。',
    '',
  ]

  const pwsh = toolchain.found.find(item => item.name === 'pwsh')?.version.replace(/^PowerShell\s*/i, '')
  const env = [
    `- 操作系统：${host.label || host.platform} ${host.release}（${host.platform} ${host.arch}，${host.cpus} 核 / ${host.memoryGB} GB）`,
    `- Shell：${host.shell}${pwsh ? ` ${pwsh}` : ''}${host.terminal ? `，终端 ${host.terminal}` : ''}`,
    `- Node ${host.node}；区域 ${host.locale}；时区 ${host.timezone}`,
    `- 主目录：${host.home}`,
  ]
  if (wsl.length) env.push(`- WSL 发行版：${wsl.join(', ')}`)
  lines.push(...tile('用户环境', env))

  const tools = toolchain.found.map(item => `- ${item.name}：${item.version}`)
  if (toolchain.missing.length) tools.push(`- 未检出：${listOf(toolchain.missing, 14)}`)
  lines.push(...tile('工具链（按 PATH 实测版本）', tools))

  lines.push(
    ...tile('geini 配置与扩展', [
      `- 模型：${geini.provider} / ${geini.model}${geini.endpoint ? `（${geini.endpoint}）` : ''}`,
      `- 权限模式 ${geini.permissionMode}；TUI ${geini.tui ? '开' : '关'}${geini.thinking ? `；thinking ${geini.thinking}` : ''}`,
      `- 技能（${geini.skills.length}）：${listOf(geini.skills, 16)}`,
      `- MCP 服务器（${geini.servers.length}）：${listOf(geini.servers, 12)}`,
      `- 插件（${geini.plugins.length}）：${listOf(geini.plugins, 8)}`,
      `- hooks：${listOf(geini.hooks, 8)}`,
    ]),
  )

  const spaces = workspaces.map(item => {
    const detail = item.manifest.length ? `；${item.manifest.join('；')}` : ''
    const exts = item.exts.length ? `；${item.exts.map(([ext, count]) => `${ext}×${count}`).join(', ')}` : ''
    return `- ${shortHome(item.path, host.home)} — ${item.sessions} 个会话${detail}${exts}`
  })
  lines.push(
    ...tile(
      `常用工作区（共 ${facts.totalSessions} 个会话，按最近使用取前 ${spaces.length} 个）`,
      spaces.length ? spaces : ['- 未找到已记录会话的工作区'],
    ),
  )

  const habit = []
  if (usage.sessions > 0) {
    habit.push(
      `- 样本：${usage.sessions} 个会话、${usage.messages} 条用户消息${usage.first ? `（${usage.first} ~ ${usage.last}）` : ''}`,
    )
  } else {
    habit.push('- 样本：本机还没有历史会话记录')
  }
  if (usage.tools.length) {
    habit.push(`- 工具调用：${usage.tools.map(([name, count]) => `${name} ${count}`).join(', ')}`)
  }
  if (usage.verbs.length) {
    habit.push(`- 命令首词：${usage.verbs.map(([name, count]) => `${name} ${count}`).join(', ')}`)
  }
  if (usage.exts.length) {
    habit.push(`- 读写最多的文件类型：${usage.exts.map(([ext, count]) => `${ext} ${count}`).join(', ')}`)
  }
  if (usage.commands.length) {
    habit.push(`- 常用斜杠命令：${usage.commands.map(([name, count]) => `/${name} ${count}`).join(', ')}`)
  }
  if (usage.messages > 0) {
    const { chinese, english, other } = usage.languages
    habit.push(`- 用户消息语言：中文 ${chinese} 条 / 英文 ${english} 条 / 其他 ${other} 条（共 ${usage.messages} 条）`)
  }
  lines.push(...tile('使用习惯（实测）', habit))

  // 近期活动是动态层：整份重生时一并生成，平时由 refreshRecentActivity 单独刷新。
  if (facts.recent) lines.push('', renderRecentBlock(facts.recent))

  lines.push(BLOCK_END)
  return lines.join('\n')
}

// 只替换自动段，段外的手写内容原样保留。
export function applyProfileBlock(existing, block) {
  const text = String(existing ?? '')
  const begin = text.indexOf(BLOCK_BEGIN)
  const end = text.indexOf(BLOCK_END)
  if (begin !== -1 && end > begin) {
    return text.slice(0, begin) + block + text.slice(end + BLOCK_END.length)
  }
  if (!text.trim()) return `${block}\n`
  return `${text.replace(/\s*$/, '')}\n\n${block}\n`
}

async function readProfileFile(file) {
  try {
    return await readTextFile(file, { allowUtf16: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

export async function previewUserProfile({ cwd = process.cwd(), runtime = null, probe = true, file = userProfilePath() }: any = {}) {
  const facts = await collectProfileFacts({ cwd, runtime, probe })
  const existing = await readProfileFile(file)
  return { file, existing, content: applyProfileBlock(existing, renderProfile(facts)), facts }
}

async function writeProfileAtomic(file, content) {
  const dir = path.dirname(file)
  const temp = path.join(dir, `.USER-${process.pid}-${randomUUID()}.tmp`)
  await mkdir(dir, { recursive: true })
  await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' })
  await rename(temp, file)
}

export async function regenerateUserProfile({ cwd = process.cwd(), runtime = null, file = userProfilePath(), probe = true }: any = {}) {
  const { existing, content, facts } = await previewUserProfile({ cwd, runtime, probe, file })
  await writeProfileAtomic(file, content)
  return { file, content, facts, created: !existing.trim(), keptManual: Boolean(existing.trim()) }
}

// 只刷新“近期活动”段（动态层）：不重探工具链、不碰稳定事实段与段外手写区。
// 档案还不存在时什么都不做（返回 reason:'missing'）；minIntervalMs 内刚刷过就跳过，除非 force。
export async function refreshRecentActivity({
  cwd = process.cwd(),
  now = Date.now(),
  file = userProfilePath(),
  days = RECENT_DAYS,
  minIntervalMs = 5 * 60 * 1000,
  force = false,
  projectsRoot,
}: any = {}) {
  const existing = await readProfileFile(file)
  if (!existing.trim()) return { refreshed: false, reason: 'missing', file }
  const begin = existing.indexOf(RECENT_BEGIN)
  const end = existing.indexOf(RECENT_END)
  if (!force && begin !== -1 && end > begin) {
    const at = Date.parse(existing.slice(begin).match(RECENT_AT)?.[1] ?? '')
    if (Number.isFinite(at) && now >= at && now - at < minIntervalMs) return { refreshed: false, reason: 'fresh', file }
  }
  const activity = await collectRecentActivity({ cwd, now, days, projectsRoot })
  const content = applyRecentBlock(existing, renderRecentBlock(activity))
  await writeProfileAtomic(file, content)
  return { refreshed: true, file, content, activity }
}

export async function ensureUserProfile({ cwd = process.cwd(), runtime = null, file = userProfilePath() }: any = {}) {
  if ((await readProfileFile(file)).trim()) return { file, created: false }
  const result = await regenerateUserProfile({ cwd, runtime, file })
  return { file, created: true, facts: result.facts }
}

export async function loadUserProfile(file = userProfilePath()) {
  return (await readProfileFile(file)).trim()
}
