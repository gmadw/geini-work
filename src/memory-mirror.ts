// 记忆镜像的 Node 适配层：定位 geini 的项目/全局记忆与会话目录，读取、合并
// 并原子写出 MCP server-memory 可读的知识图谱 JSONL。写回与 MCP memory 共用同一把文件锁。
// CLI 在 scripts/memory-mirror.ts；内置 cron 任务 memory-mirror 也调用这里。

import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { geiniPath, sessionsDir } from './config.ts'
import {
  globalColdMemoryFile,
  globalMemoryFile,
  projectColdMemoryFile,
  projectMemoryFile,
} from './memory.ts'
import {
  mergeGraph,
  nameOnce,
  parseGraphText,
  parseMemoryEntries,
  sessionEntityFromText,
} from '../core/memory-mirror.ts'
import { loadGraphState, serializeGraphState, withFileLock } from '../mcp/_lib/memory-store.mts'

export const MIRROR_OUTPUT_NAME = 'memory-mcp.jsonl'
export const MEMORY_SCOPES = ['all', 'project', 'global', 'off']

export const defaultMirrorOut = () => geiniPath(MIRROR_OUTPUT_NAME)

export function expandHome(value) {
  const raw = String(value ?? '')
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(homedir(), raw.slice(2))
  return raw
}

export function resolveMirrorPath(value, baseDir = process.cwd()) {
  const expanded = expandHome(value)
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded)
}

async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error(`读取文件失败：${file}。请确认文件存在且当前用户有读权限。`, { cause: error })
  }
}

function positiveInt(value, name, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${name} 需要正整数，收到 "${value}"`)
  }
  return number
}

export async function collectGeiniMemory(project, which = 'all') {
  const sources = []
  if (which === 'all' || which === 'project') {
    sources.push({ file: projectMemoryFile(project), scope: 'project', layer: 'hot' })
    sources.push({ file: projectColdMemoryFile(project), scope: 'project', layer: 'cold' })
  }
  if (which === 'all' || which === 'global') {
    sources.push({ file: globalMemoryFile(), scope: 'global', layer: 'hot' })
    sources.push({ file: globalColdMemoryFile(), scope: 'global', layer: 'cold' })
  }

  const entities = []
  const files = []
  for (const source of sources) {
    const raw = await readIfExists(source.file)
    if (raw === null) continue
    files.push(source.file)
    for (const entry of parseMemoryEntries(raw)) {
      const observations = [entry.date ? `[${entry.date}] ${entry.text}` : entry.text]
      observations.push(`scope: ${source.scope}${source.layer === 'cold' ? ' (cold layer)' : ''}`)
      // entityType 用第一个标签，便于在 open_nodes 里按类型筛；
      // 没有标签时按作用域区分，让 geini 自己的条目和别处导入的能区分开。
      const entityType = entry.tags[0] ?? (source.scope === 'global' ? 'geini-global-memory' : 'geini-memory')
      entities.push({ name: entry.text, entityType, observations })
    }
  }
  return { entities, files }
}

async function readGraph(file) {
  const raw = await readIfExists(file)
  return raw === null ? { entities: [], relations: [] } : parseGraphText(raw)
}

async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, content, 'utf8')
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {
      // 清理临时文件失败不能掩盖真正导致写入失败的原始错误。
    })
    throw error
  }
}

async function resolveSessionFile(wanted, { project, baseDir }) {
  const direct = resolveMirrorPath(wanted, baseDir)
  if (existsSync(direct)) return direct
  const dir = sessionsDir(project)
  const candidate = path.join(dir, wanted.endsWith('.jsonl') ? wanted : `${wanted}.jsonl`)
  if (existsSync(candidate)) return candidate
  const names = await readdir(dir).catch(() => [])
  const match = names.filter(name => name.startsWith(wanted)).sort()[0]
  if (!match) throw new Error(`找不到会话 ${wanted}：${dir} 里没有匹配的文件`)
  return path.join(dir, match)
}

export async function mirrorMemory({
  out = defaultMirrorOut(),
  baseDir = process.cwd(),
  project = process.cwd(),
  memory = 'all',
  opencode = 'auto',
  sessionFiles = [],
  sessions = false,
  maxObs = 40,
  maxSessions = 10,
  keepExisting = false,
  lockOptions,
}: any = {}) {
  const scope = String(memory || 'all').toLowerCase()
  if (!MEMORY_SCOPES.includes(scope)) {
    throw new Error(`memory 只能是 ${MEMORY_SCOPES.join('|')}，收到 "${memory}"`)
  }
  const obsLimit = positiveInt(maxObs, 'maxObs / --max-obs', 40)
  const sessionLimit = positiveInt(maxSessions, 'maxSessions / --max-sessions', 10)
  const outPath = resolveMirrorPath(out, baseDir)
  const projectDir = resolveMirrorPath(project, baseDir)
  const notes = []
  let incoming = { entities: [], relations: [] }

  if (scope !== 'off') {
    const collected = await collectGeiniMemory(projectDir, scope)
    if (collected.entities.length === 0) {
      notes.push('geini 记忆：没有条目（memory.md / memory.cold.md 不存在或为空）')
    } else {
      incoming = mergeGraph(incoming, { entities: nameOnce(collected.entities), relations: [] })
      notes.push(`geini 记忆：${collected.entities.length} 条，来自 ${collected.files.join(', ')}`)
    }
  }

  const opencodeOption = opencode === undefined || opencode === null ? 'auto' : String(opencode)
  if (opencodeOption !== 'off') {
    const candidates =
      opencodeOption === 'auto'
        ? [path.join(homedir(), '.local', 'share', 'opencode', 'memory.jsonl')]
        : [resolveMirrorPath(opencodeOption, baseDir)]
    const found = candidates.find(file => existsSync(file))
    if (!found) {
      if (opencodeOption !== 'auto') throw new Error(`opencode 记忆文件不存在：${candidates[0]}`)
    } else {
      const extra = await readGraph(found)
      incoming = mergeGraph(incoming, extra)
      notes.push(`opencode：${extra.entities.length} entity / ${extra.relations.length} relation，来自 ${found}`)
    }
  }

  // 可以重复给 --session，一次把多个 agent 的记录并进同一份镜像。
  for (const wanted of sessionFiles ?? []) {
    const file = await resolveSessionFile(String(wanted), { project: projectDir, baseDir })
    const entity = sessionEntityFromText(await readFile(file, 'utf8'), file, { maxObs: obsLimit })
    incoming = mergeGraph(incoming, { entities: [entity], relations: [] })
    notes.push(`会话：${entity.name}（${entity.observations.length} 条 observation）`)
  }

  if (sessions) {
    const dir = sessionsDir(projectDir)
    const names = (await readdir(dir).catch(() => [])).filter(name => name.endsWith('.jsonl')).sort().reverse()
    if (names.length === 0) notes.push(`会话：${dir} 下没有 .jsonl`)
    const chosen = names.slice(0, sessionLimit)
    const entities = []
    for (const name of chosen) {
      const file = path.join(dir, name)
      entities.push(sessionEntityFromText(await readFile(file, 'utf8'), file, { maxObs: obsLimit }))
    }
    incoming = mergeGraph(incoming, { entities, relations: [] })
    if (entities.length) notes.push(`会话：导出 ${entities.length} 个（${dir}）`)
  }

  // 来源收集不占用目标文件锁；写回阶段与 MemoryGraphStore.withLock 共用 `${out}.lock`。
  // --keep-existing 必须在锁内重新读最新图谱再合并，否则先读旧快照再整份写回会抹掉锁等待期间提交的写入。
  const graph = await withFileLock(`${outPath}.lock`, async () => {
    if (!keepExisting) {
      await writeAtomic(outPath, serializeGraphState(incoming))
      return incoming
    }
    const { graph: existing, unreadable } = await loadGraphState(outPath)
    notes.unshift(`保留已有：${existing.entities.length} 个 entity`)
    const merged = mergeGraph(existing, incoming)
    await writeAtomic(outPath, serializeGraphState(merged, unreadable))
    return merged
  }, lockOptions)
  notes.push(`写出：${outPath}（${graph.entities.length} entity / ${graph.relations.length} relation）`)
  return { out: outPath, entities: graph.entities.length, relations: graph.relations.length, notes }
}
