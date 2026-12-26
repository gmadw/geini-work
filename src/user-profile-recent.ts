// 画像的“近期活动”层：近 14 天活跃的工作区、进行中的事项（Space）、命令偏好变化。
// 与稳定事实分开成独立标记段，会话结束或内置 cron（profile-refresh）可以只刷这一段，不必重探整机。
// 纯计算 + 读盘，不写盘；写盘由 user-profile.ts 的 refreshRecentActivity 负责。

import { readFile, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_DIR } from './config.ts'
import { listSpaces } from './spaces.ts'

export const RECENT_BEGIN = '<!-- geini:profile:recent:begin -->'
export const RECENT_END = '<!-- geini:profile:recent:end -->'
export const RECENT_AT = /<!-- geini:recent:at (\S+) -->/
export const RECENT_DAYS = 14

const DAY_MS = 24 * 3600 * 1000
const MAX_SESSION_FILES = 30
const MAX_SESSION_BYTES = 8 * 1024 * 1024
const MAX_WORKSPACES = 5
const MAX_SPACES = 8

function day(ms) {
  if (!ms) return '未知'
  return new Date(ms).toISOString().slice(0, 10)
}

function shortHome(value) {
  const home = os.homedir()
  const text = String(value ?? '')
  return home && text.toLowerCase().startsWith(home.toLowerCase()) ? `~${text.slice(home.length)}` : text
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 元数据缺失或损坏按“没有”处理：画像缺一行好过整个生成失败。
    return null
  }
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function sessionFiles(dir) {
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.jsonl'))
  } catch {
    return []
  }
  const files = await Promise.all(
    names.map(async name => {
      const file = path.join(dir, name)
      try {
        const info = await stat(file)
        return { file, mtime: info.mtime.getTime(), size: info.size }
      } catch {
        return null
      }
    }),
  )
  return files.filter(Boolean)
}

async function projectDirs(root) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const projects = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const workspace = (await readJson(path.join(dir, 'workspace.json')))?.workspace ?? ''
    projects.push({ dir, workspace, files: await sessionFiles(path.join(dir, 'sessions')) })
  }
  return projects
}

function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim())
    .filter(Boolean)
    .join('\n')
}

function commandVerb(command) {
  const first = String(command).trim().split(/\s+/)[0] ?? ''
  if (!first || first.startsWith('-') || first.startsWith('$')) return ''
  const verb = path.basename(first.replace(/["']/g, '')).replace(/\.exe$/i, '')
  return verb && verb.length <= 24 ? verb : ''
}

function bump(map, key) {
  if (key) map.set(key, (map.get(key) ?? 0) + 1)
}

function sorted(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
}

// 两条窗口分别统计斜杠命令与 shell 首词：recent = [since, until]，previous = [prevSince, since)。
async function commandShift(files, { since, prevSince, until }) {
  const empty = () => new Map()
  const windows = {
    recent: { slash: empty(), verbs: empty() },
    previous: { slash: empty(), verbs: empty() },
  }
  const newest = [...files].filter(file => file.mtime >= prevSince).sort((a, b) => b.mtime - a.mtime)
  const picked = []
  let bytes = 0
  for (const file of newest) {
    if (picked.length >= MAX_SESSION_FILES || (picked.length > 0 && bytes + file.size > MAX_SESSION_BYTES)) break
    picked.push(file)
    bytes += file.size
  }
  const counts = { recent: 0, previous: 0 }
  for (const file of picked) {
    let raw = ''
    try {
      raw = await readFile(file.file, 'utf8')
    } catch {
      continue
    }
    for (const line of raw.split('\n')) {
      if (!line) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      const ts = Date.parse(event?.ts ?? '')
      if (!Number.isFinite(ts) || event?.type !== 'message' || !event.message) continue
      const bucket = ts >= since && ts <= until ? 'recent' : ts >= prevSince && ts < since ? 'previous' : null
      if (!bucket) continue
      const { message } = event
      if (message.role === 'user') {
        const slash = messageText(message.content).match(/^\/([\w-]+)/)
        if (slash) {
          bump(windows[bucket].slash, slash[1])
          counts[bucket]++
        }
      } else if (message.role === 'assistant' && Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block?.type !== 'tool_use' || typeof block.input?.command !== 'string') continue
          bump(windows[bucket].verbs, commandVerb(block.input.command))
        }
      }
    }
  }
  return {
    slash: { recent: sorted(windows.recent.slash), previous: sorted(windows.previous.slash), samples: counts.recent },
    verbs: { recent: sorted(windows.recent.verbs), previous: sorted(windows.previous.verbs) },
    filesScanned: picked.length,
  }
}

function spaceFacts(workspace, spaces) {
  return spaces
    .map(space => ({
      workspace,
      id: space.id,
      name: space.name ?? space.id,
      goal: String(space.goal ?? '').slice(0, 80),
      updatedAt: Number(space.updatedAt ?? 0),
    }))
    .filter(item => item.id)
}

export async function collectRecentActivity({
  cwd = process.cwd(),
  now = Date.now(),
  days = RECENT_DAYS,
  projectsRoot = path.join(CONFIG_DIR, 'projects'),
}: any = {}) {
  const until = now
  const since = now - days * DAY_MS
  const prevSince = since - days * DAY_MS
  const projects = await projectDirs(projectsRoot)

  const workspaces = []
  for (const project of projects) {
    const recent = project.files.filter(file => file.mtime >= since)
    if (!recent.length) continue
    const lastAt = recent.reduce((max, file) => Math.max(max, file.mtime), 0)
    workspaces.push({ path: project.workspace, sessions: recent.length, lastAt })
  }
  workspaces.sort((a, b) => b.lastAt - a.lastAt)

  // 事项没有“已关闭”状态字段：列出当前工作区与近期活跃工作区里现有的全部 Space，按最近更新排序，
  // 超过 14 天未更新的标注出来，由读者判断是否还在进行。
  const roots = []
  for (const dir of [path.resolve(cwd), ...workspaces.map(item => item.path)]) {
    if (!dir || roots.includes(dir)) continue
    roots.push(dir)
  }
  const spaces = []
  for (const dir of roots.slice(0, MAX_WORKSPACES + 1)) {
    if (!(await exists(path.join(dir, '.geini', 'spaces')))) continue
    try {
      spaces.push(...spaceFacts(dir, await listSpaces(dir)))
    } catch {
      // 单个工作区的事项目录读不出不影响其他工作区
    }
  }
  spaces.sort((a, b) => b.updatedAt - a.updatedAt)

  const allFiles = projects.flatMap(project => project.files)
  const shift = await commandShift(allFiles, { since, prevSince, until })
  return {
    generatedAt: new Date(now).toISOString(),
    days,
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    sinceMs: since,
    workspaces: workspaces.slice(0, MAX_WORKSPACES),
    spaces: spaces.slice(0, MAX_SPACES),
    commandShift: shift,
  }
}

function shiftLine(label, recent, previous) {
  const prevMap = new Map(previous)
  const recentNames = new Set(recent.map(([name]) => name))
  const parts = recent.slice(0, 6).map(([name, count]) => {
    const before = Number(prevMap.get(name) ?? 0)
    const now = Number(count)
    const delta = before === 0 ? '新增' : now === before ? '持平' : `${now > before ? '+' : ''}${now - before}`
    return `${label === '斜杠命令' ? `/${name}` : name} ${count}（前 ${RECENT_DAYS} 天 ${before}，${delta}）`
  })
  const dropped = previous.filter(([name]) => !recentNames.has(name)).slice(0, 3).map(([name]) => (label === '斜杠命令' ? `/${name}` : name))
  if (dropped.length) parts.push(`近 ${RECENT_DAYS} 天不再出现：${dropped.join('、')}`)
  return parts
}

export function renderRecentBlock(activity) {
  const lines = [
    RECENT_BEGIN,
    `<!-- geini:recent:at ${activity.generatedAt} -->`,
    `## 近期活动（近 ${activity.days} 天，截至 ${day(Date.parse(activity.until))}）`,
    `> 本段由 geini 于 ${activity.generatedAt} 自动刷新；统计窗口 ${day(Date.parse(activity.since))} ~ ${day(Date.parse(activity.until))}。` +
      '来源：`~/.geini/projects/*/sessions` 会话文件修改时间与用户消息、各工作区 `.geini/spaces/*/space.json`。' +
      '会话结束或内置 cron `profile-refresh` 只刷新本段，段外手写内容保留。',
    '',
  ]

  const ws = activity.workspaces.map(item => `- ${shortHome(item.path)} — 近 ${activity.days} 天 ${item.sessions} 个会话（最近 ${day(item.lastAt)}）`)
  lines.push('### 近期工作区（按会话修改时间计）', ws.length ? ws.join('\n') : `- 近 ${activity.days} 天没有会话记录`, '')

  const spaces = activity.spaces.map(item => {
    const stale = item.updatedAt && item.updatedAt < activity.sinceMs ? `，超过 ${activity.days} 天未更新` : ''
    const goal = item.goal ? ` — ${item.goal}` : ''
    return `- ${item.name}${goal}（最近更新 ${day(item.updatedAt)}${stale}；${shortHome(item.workspace)}）`
  })
  lines.push(
    `### 进行中的事项（Space；共 ${activity.spaces.length} 个，按最近更新排序）`,
    spaces.length ? spaces.join('\n') : '- 当前与近期工作区里没有记录中的事项',
    '',
  )

  const { slash, verbs, filesScanned } = activity.commandShift
  const shiftLines = []
  if (slash.recent.length) {
    for (const part of shiftLine('斜杠命令', slash.recent, slash.previous)) shiftLines.push(`- ${part}`)
  } else {
    shiftLines.push(`- 斜杠命令：近 ${activity.days} 天没有样本（前 ${activity.days} 天 ${slash.previous.length} 种）`)
  }
  if (verbs.recent.length) {
    const top = shiftLine('命令首词', verbs.recent.slice(0, 6), verbs.previous).join('；')
    shiftLines.push(`- 命令首词：${top}`)
  }
  lines.push(`### 命令偏好变化（近 ${activity.days} 天 vs 前 ${activity.days} 天；采样 ${filesScanned} 个会话文件）`, shiftLines.join('\n'), '')

  lines.push(RECENT_END)
  return lines.join('\n')
}

// 只替换近期活动段：优先换已有标记段；旧档案（整段里还没有 recent 标记）插到 profile 段结束前；都没有就追加到文末。
export function applyRecentBlock(existing, block) {
  const text = String(existing ?? '')
  const begin = text.indexOf(RECENT_BEGIN)
  const end = text.indexOf(RECENT_END)
  if (begin !== -1 && end > begin) {
    return text.slice(0, begin) + block + text.slice(end + RECENT_END.length)
  }
  const profileEnd = text.indexOf('<!-- geini:profile:end -->')
  if (profileEnd !== -1) {
    return `${text.slice(0, profileEnd).replace(/\s*$/, '\n')}${block}\n${text.slice(profileEnd)}`
  }
  const trimmed = text.replace(/\s*$/, '')
  return `${trimmed ? `${trimmed}\n\n` : ''}${block}\n`
}