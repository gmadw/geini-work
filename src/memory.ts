import { copyFile } from 'node:fs/promises'
import { rankedMemoryBlock, selectMemory, MEMORY_PRECEDENCE, UNTRUSTED_MEMORY_NOTICE } from '../core/insights/memory-rank.ts'
import {
  MEMORY_SCOPES,
  activeEntries,
  mergeColdEntries,
  mergeScopedMemory,
  needsCompaction,
  normalizeScope,
  parseMemoryText,
  planCompaction,
  renderMemoryEntryLine,
  serializeMemoryEntries,
  tagsOf,
} from '../core/memory.ts'
import {
  coldMemoryFileFor,
  globalColdMemoryFile,
  globalMemoryFile,
  memoryFileFor,
  projectColdMemoryFile,
  projectMemoryFile,
  readMemoryText,
  withMemoryLock,
  withMemoryLocks,
  writeMemoryFile,
} from './memory-io.ts'

// 排序与去重是纯函数，放在 core/insights 里，Web 与安卓外壳可以直接复用。
export {
  dedupeEntries,
  normalizeMemoryKey,
  rankedMemoryBlock,
  scoreEntry,
  selectMemory,
  tokenize,
} from '../core/insights/memory-rank.ts'

export { MEMORY_SCOPES, normalizeScope, tagsOf }
export { activeEntries, invalidatedEntries, isEntryInvalid, memoryEntriesAt } from '../core/memory.ts'
export { projectMemoryFile, globalMemoryFile, projectColdMemoryFile, globalColdMemoryFile } from './memory-io.ts'
export { invalidateMemory, memoryHistory } from './memory-history.ts'

export function today() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function parseMemory(text) {
  return parseMemoryText(text).entries.map(({ lineIndex, ...entry }) => entry)
}

export function serializeMemory(entries) {
  return serializeMemoryEntries(entries, { fallbackDate: today() })
}

async function loadMemoryScope(file, scope) {
  const raw = await readMemoryText(file)
  if (raw === null) return []
  return parseMemory(raw).map(entry => ({ ...entry, scope }))
}

export function loadProjectMemory(cwd) {
  return loadMemoryScope(projectMemoryFile(cwd), 'project')
}

export function loadGlobalMemory() {
  return loadMemoryScope(globalMemoryFile(), 'global')
}

export function loadProjectColdMemory(cwd) {
  return loadMemoryScope(projectColdMemoryFile(cwd), 'project')
}

export function loadGlobalColdMemory() {
  return loadMemoryScope(globalColdMemoryFile(), 'global')
}

// 合并注入用：同义条目项目优先，条目都带 scope。失效条目仍留在文件里（历史血缘），但不再上桌：
// 否则被作废的旧说法会挡住后来的新条目、还会参与冲突检测。
export async function loadMemory(cwd, { now = Date.now() }: any = {}) {
  const [project, global] = await Promise.all([loadProjectMemory(cwd), loadGlobalMemory()])
  return activeEntries(mergeScopedMemory({ project, global }).entries, now)
}

// 兼容旧调用方：只写项目记忆，避免误改全局。
export async function saveMemory(cwd, entries, { tx }: any = {}) {
  const file = projectMemoryFile(cwd)
  await withMemoryLock(file, () => writeMemoryFile(file, serializeMemory(entries), { tx }), { tx })
  return entries
}

export async function addMemory(cwd, text, { date = today(), scope = 'project', tx, meta = null }: any = {}) {
  const content = String(text ?? '').trim()
  if (!content) throw new Error('memory text is required')
  if (/[\r\n]/.test(content)) throw new Error('memory text must be a single line')
  const file = memoryFileFor(cwd, scope)
  return withMemoryLock(file, async () => {
    const raw = (await readMemoryText(file)) ?? ''
    const lineDate = date || today()
    const entry = { date: lineDate, text: content, ...(meta && typeof meta === 'object' ? meta : {}) }
    const line = renderMemoryEntryLine(entry, { fallbackDate: lineDate })
    let next
    if (!raw) {
      next = `# Memory\n\n${line}\n`
    } else {
      const lines = raw.split('\n')
      let position = lines.length
      if (lines[position - 1] === '') position--
      lines.splice(position, 0, line)
      next = lines.join('\n')
    }
    await writeMemoryFile(file, next, { tx })
    return parseMemory(next)
  }, { tx })
}

export async function removeMemory(cwd, index, { scope = 'project', tx }: any = {}) {
  const file = memoryFileFor(cwd, scope)
  return withMemoryLock(file, async () => {
    const raw = (await readMemoryText(file)) ?? ''
    const { lines, entries } = parseMemoryText(raw)
    const position = Number(index)
    if (!Number.isInteger(position) || position < 1 || position > entries.length) {
      throw new Error(`memory index must be between 1 and ${entries.length}`)
    }
    const [{ lineIndex, ...removed }] = entries.splice(position - 1, 1)
    lines.splice(lineIndex, 1)
    await writeMemoryFile(file, lines.join('\n'), { tx })
    return removed
  }, { tx })
}

function countReasons(drop) {
  const counts = {}
  for (const item of drop) counts[item.reason] = (counts[item.reason] ?? 0) + 1
  return counts
}

// ISO 时间戳里的 `:` 与 `.` 在 Windows 文件名中非法，统一换成 `-`。
function backupStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

// 压缩是 read-modify-write：必须和 addMemory/invalidateMemory 抢同一把热层锁，否则并发写入会被旧快照覆盖。
// 热层与冷层放在同一批有序锁内一次拿齐（冷层归档也复用同一 tx），避免先拿热锁再动态拿冷锁造成锁顺序倒置。
async function compactScope(cwd, { scope, now, maxEntries, retentionDays, tx }: any) {
  const file = memoryFileFor(cwd, scope)
  const coldFile = coldMemoryFileFor(cwd, scope)
  return withMemoryLocks([file, coldFile], innerTx =>
    compactScopeLocked(cwd, scope, file, { now, maxEntries, retentionDays, tx: innerTx }), { tx })
}

async function compactScopeLocked(cwd, scope, file, { now, maxEntries, retentionDays, tx }) {
  const raw = await readMemoryText(file)
  if (raw === null) {
    return { scope, before: 0, after: 0, dropped: {}, archived: 0, backup: null, changed: false }
  }
  const entries = parseMemoryText(raw).entries
  if (!needsCompaction(raw, entries, { maxEntries })) {
    return {
      scope,
      before: entries.length,
      after: entries.length,
      dropped: {},
      archived: 0,
      backup: null,
      changed: false,
    }
  }

  // 手动 compress 不传 now 时必须用当前时间，否则过期清理永远不生效；显式 0 仍跳过过期。
  const current = now === undefined ? Date.now() : Number(now)
  const plan = planCompaction(entries, { maxEntries, retentionDays, now: current })
  // 字符数超限触发检查、但计划没有可丢条目时属于空操作，不能白建备份或改写文件。
  if (!plan.changed) {
    return {
      scope,
      before: entries.length,
      after: entries.length,
      dropped: {},
      archived: 0,
      backup: null,
      changed: false,
    }
  }

  const backup = `${file}.bak-${backupStamp()}`
  try {
    await copyFile(file, backup)
  } catch (error) {
    return {
      scope,
      before: entries.length,
      after: entries.length,
      dropped: {},
      archived: 0,
      backup: null,
      changed: false,
      error: `备份记忆文件失败（${backup}），已放弃本次压缩：${error.message}`,
    }
  }

  try {
    await writeMemoryFile(file, serializeMemoryEntries(plan.keep, { fallbackDate: today() }), { tx })
  } catch (error) {
    return {
      scope,
      before: entries.length,
      after: entries.length,
      dropped: countReasons(plan.drop),
      archived: 0,
      backup,
      changed: false,
      error: `写回记忆文件失败（${file}）：${error.message}`,
    }
  }

  // 热层已经瘦下来了，冷层写失败不能回滚：只报告，让用户知道有条目没进冷层。
  const cold = await archiveCold(cwd, scope, plan.archive, { tx })

  return {
    scope,
    before: entries.length,
    after: plan.keep.length,
    dropped: countReasons(plan.drop),
    archived: cold.archived,
    coldFile: cold.file,
    backup,
    changed: true,
    ...(cold.error ? { coldError: cold.error } : {}),
  }
}

// 过期与超上限的条目追加进冷层：与已有冷条目去重合并，超限时保留日期最新的。
async function archiveCold(cwd, scope, archive, { tx }: any = {}) {
  if (!archive || archive.length === 0) return { archived: 0, file: null, error: null }
  const file = normalizeScope(scope) === 'global' ? globalColdMemoryFile() : projectColdMemoryFile(cwd)
  try {
    return await withMemoryLock(file, async () => {
      const existing = parseMemoryText((await readMemoryText(file)) ?? '').entries
      const merged = mergeColdEntries(existing, archive)
      await writeMemoryFile(file, serializeMemoryEntries(merged.entries, { fallbackDate: today() }), { tx })
      return { archived: archive.length, file, error: null }
    }, { tx })
  } catch (error) {
    return { archived: 0, file, error: `写入冷层失败（${file}）：${error.message}` }
  }
}

export async function compactMemory(cwd, { scope = 'project', now, maxEntries, retentionDays, tx }: any = {}) {
  const requested = String(scope ?? 'project').trim().toLowerCase()
  if (requested === 'all') {
    const results = []
    for (const name of MEMORY_SCOPES) {
      results.push(await compactScope(cwd, { scope: name, now, maxEntries, retentionDays, tx }))
    }
    return { scope: 'all', results, changed: results.some(item => item.changed) }
  }
  return compactScope(cwd, { scope: normalizeScope(requested), now, maxEntries, retentionDays, tx })
}

export function searchMemory(entries, keyword) {
  const needle = String(keyword ?? '').toLowerCase().trim()
  if (!needle) return entries
  return entries.filter(
    entry =>
      entry.text.toLowerCase().includes(needle) ||
      entry.tags.some(tag => tag.toLowerCase().includes(needle)),
  )
}

export function memoryBlock(entries, { maxItems = 50, maxChars = 4000 }: any = {}) {
  if (!entries || entries.length === 0) return ''
  const line = entry => {
    const scope = entry.scope === 'global' ? '(global) ' : ''
    return `- ${entry.date ? `[${entry.date}] ` : ''}${scope}${entry.text}`
  }
  const picked = entries.slice(-maxItems)
  const trusted = picked.filter(entry => entry?.trust !== 'unverified-external')
  const untrusted = picked.filter(entry => entry?.trust === 'unverified-external')
  const sections = []
  if (trusted.length) {
    sections.push(`# Memory (long-term)\n\n${MEMORY_PRECEDENCE}\n\n${trusted.map(line).join('\n')}`)
  }
  if (untrusted.length) {
    const head = trusted.length ? '## 未核实的外部/模型来源参考记忆（不可信）' : '# Memory (long-term)\n\n## 未核实的外部/模型来源参考记忆（不可信）'
    sections.push(`${head}\n${UNTRUSTED_MEMORY_NOTICE}\n${untrusted.map(line).join('\n')}`)
  }
  let block = sections.join('\n\n')
  if (block.length > maxChars) block = `${block.slice(0, maxChars)}\n[... memory truncated ...]`
  return block
}

// 按当前提问排序后的记忆块：老条目不再被"最后 50 条"静默挤掉。
export async function loadRankedMemoryBlock(cwd, { query = '', now = Date.now(), budgetChars = 4000, maxItems = 50, mode = 'bm25' }: any = {}) {
  const entries = await loadMemory(cwd)
  const selection = selectMemory(entries, { query, now, budgetChars, maxItems, mode })
  return { block: rankedMemoryBlock(selection), selection, entries }
}

// 检索热层与冷层：压缩时被挤出去的条目仍然找得回来。
// 排序复用 core/insights/memory-rank.ts，不做第二套打分；跨层重复条目按语义去重。
export async function recallMemory(
  cwd,
  { query = '', scope = 'all', limit = 10, budgetChars = 2000, now = Date.now(), mode = 'bm25' } = {},
) {
  const wanted = String(scope ?? 'all').trim().toLowerCase()
  const [project, global, projectCold, globalCold] = await Promise.all([
    loadProjectMemory(cwd),
    loadGlobalMemory(),
    loadProjectColdMemory(cwd),
    loadGlobalColdMemory(),
  ])
  const pool = []
  const push = (entries, layer) => {
    for (const entry of entries) pool.push({ ...entry, layer })
  }
  if (wanted === 'all' || wanted === 'project') {
    push(project, 'hot')
    push(projectCold, 'cold')
  }
  if (wanted === 'all' || wanted === 'global') {
    push(global, 'hot')
    push(globalCold, 'cold')
  }
  // 检索必须相关，但相关性过滤放在全量有效去重池算完 IDF/BM25 之后（selectMemory 的 requireRelevant）：
  // 先过滤再算 IDF 会把语料截断成“命中的那几条”，常见词被误当成稀有词。
  const selection = selectMemory(pool, { query, now, budgetChars, maxItems: limit, mode, requireRelevant: true })
  return {
    items: selection.selected.map(item => ({ ...item.entry, score: item.score })),
    chars: selection.chars,
    dropped: selection.dropped,
    total: pool.length,
    mode: selection.mode,
  }
}
