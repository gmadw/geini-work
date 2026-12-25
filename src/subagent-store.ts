// 子代理持久化：内存里的 append 句柄会随进程消失，落到磁盘才能在重启/换进程后接着问。
// 位置跟着父会话走：sessions/subagents/<sessionId>/<slug>-<hash>.jsonl。
// 首行是 meta（角色 / 模式 / 工作区），之后一行一条消息——恢复只需要这两样。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { repairInterruptedToolUses } from '../core/session/repair.ts'

export function subagentDir(sessionFile) {
  if (!sessionFile) return null
  const base = path.basename(sessionFile, '.jsonl')
  return path.join(path.dirname(sessionFile), 'subagents', base)
}

function slugOf(description) {
  const raw = String(description ?? '').trim()
  const text = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '')
  const clipped = (text || 'task').slice(0, 40)
  // 描述可以重复（"检查一下"），文件名必须唯一：后半段用哈希区分同一句话的不同任务。
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 8)
  return `${clipped}-${hash}`
}

export async function saveSubagent(sessionFile, { description, role = 'worker', mode = 'default', cwd = null, messages = [], startedToolIds = null }: any = {}) {
  const dir = subagentDir(sessionFile)
  if (!dir) return null
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `${slugOf(description)}.jsonl`)
  const meta: any = { type: 'meta', description, role, mode, cwd, updatedAt: new Date().toISOString() }
  if (Array.isArray(startedToolIds)) meta.startedToolIds = startedToolIds
  const lines = [
    JSON.stringify(meta),
    ...messages.map(message => JSON.stringify({ type: 'message', message })),
  ]
  await writeFile(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

export async function loadSubagent(sessionFile, description) {
  const dir = subagentDir(sessionFile)
  if (!dir) return null
  let raw
  try {
    raw = await readFile(path.join(dir, `${slugOf(description)}.jsonl`), 'utf8')
  } catch {
    return null
  }
  let meta = null
  const messages = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type === 'meta') meta = event
    else if (event?.type === 'message' && event.message) messages.push(event.message)
  }
  if (messages.length === 0) return null
  // 中断的子代理和中断的会话一样会留下孤儿 tool_result：读取时统一修一遍。
  // 旧文件 meta 没有 startedToolIds 时传 null，避免把已在运行的工具误标成“未开始”。
  const startedToolUseIds = Array.isArray(meta?.startedToolIds) ? meta.startedToolIds : null
  return { meta: meta ?? {}, messages: repairInterruptedToolUses(messages, { startedToolUseIds }) }
}

export async function removeSubagents(sessionFile) {
  const dir = subagentDir(sessionFile)
  if (!dir) return
  await rm(dir, { recursive: true, force: true })
}
