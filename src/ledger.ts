
import { stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadConfig, sessionsDir } from './config.ts'
import { Session } from './session.ts'
import { groupTurns, sessionTotals } from '../core/ledger.ts'
import { renderMarkdown, renderPatch, renderReplay, renderWhy } from '../core/ledger-render.ts'
import { buildTraceExport } from '../core/trace-export.ts'
import { reconcileUsageForReport } from '../core/usage-heal.ts'
import { readTranscriptText } from './session-segments.ts'

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

export async function readSessionFile(file) {
  const raw = await readTranscriptText(file)
  return raw
    .split('\n')
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

// 跨会话聚合只需要账本事件：先用子串预筛省掉大部分 JSON.parse，再丢掉压缩记录里的消息正文
// （那是单次读取里最大的内存占用，聚合完全用不到）。
export async function readLedgerEvents(file) {
  const raw = await readTranscriptText(file)
  const events = []
  for (const line of raw.split('\n')) {
    if (!line || !line.includes('"ledger"')) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      // 坏行是历史遗留，不该让整份报告失败。
      continue
    }
    if (event?.type !== 'ledger') continue
    if (event.event === 'compaction' && Array.isArray(event.evicted)) event.evicted = []
    events.push(event)
  }
  return events
}

function sessionFile(cwd, id) {
  return path.join(sessionsDir(cwd), `${id}.jsonl`)
}

// 支持完整 id、唯一前缀、跨工作区 id，以及“最近一次会话”。
export async function resolveSession(cwd, wanted) {
  const names = (await Session.list(cwd)).map(name => name.replace(/\.jsonl$/, ''))

  if (!wanted) {
    if (names.length === 0) throw new Error('这个工作区还没有会话记录，先聊一轮再来')
    const id = names[0]
    return { id, workspace: cwd, file: sessionFile(cwd, id) }
  }

  const exact = names.find(name => name === wanted)
  if (exact) return { id: exact, workspace: cwd, file: sessionFile(cwd, exact) }

  const prefixed = names.filter(name => name.startsWith(wanted))
  if (prefixed.length === 1) {
    return { id: prefixed[0], workspace: cwd, file: sessionFile(cwd, prefixed[0]) }
  }
  if (prefixed.length > 1) {
    throw new Error(`会话前缀 "${wanted}" 命中 ${prefixed.length} 个，请写得更完整：${prefixed.slice(0, 5).join(', ')}`)
  }

  const hit = await Session.findWorkspace(wanted, { currentCwd: cwd })
  if (!hit) throw new Error(`找不到会话 "${wanted}"：当前工作区和历史工作区都没有这个 id`)
  return {
    id: wanted,
    workspace: hit.workspace ?? cwd,
    file: path.join(hit.projectDir, 'sessions', `${wanted}.jsonl`),
  }
}

export function plainTurns(turns, { full = false }: any = {}) {
  return turns.map(turn => ({
    turn: turn.turn,
    prompt: turn.start?.prompt ?? '',
    at: turn.start?.ts ?? null,
    mode: turn.start?.mode ?? null,
    model: turn.start?.model ?? null,
    provider: turn.start?.provider ?? null,
    injection: turn.injection
      ? {
          systemVersion: turn.injection.systemVersion ?? null,
          systemTokens: turn.injection.systemTokens ?? 0,
          sections: turn.injection.sections ?? [],
          memory: turn.injection.memory ?? { count: 0, items: [] },
          lessons: turn.injection.lessons ?? null,
          skills: turn.injection.skills ?? [],
          mcp: turn.injection.mcp ?? [],
        }
      : null,
    rounds: turn.roundList.map(round => ({
      round: round.round,
      request: round.request ?? null,
      response: round.response ?? null,
      tools: round.calls.map(item => ({ call: item.call, result: item.result })),
      orphans: round.orphans ?? [],
    })),
    subagents: (turn.subagents ?? []).map(event => ({
      kind: event.kind ?? null,
      id: event.id ?? null,
      ok: event.ok ?? null,
      endReason: event.endReason ?? null,
      rounds: event.rounds ?? null,
      usage: event.usage ?? null,
      cost: event.cost ?? null,
      durationMs: event.durationMs ?? null,
      ...(full ? { trace: event.trace ?? [] } : {}),
    })),
    compactions: (turn.compactions ?? []).map(event => ({
      before: event.before,
      after: event.after,
      removed: event.removed,
      summaryChars: event.summaryChars ?? 0,
      evicted: (event.evicted ?? []).map(item => ({
        index: item.index,
        role: item.role,
        kind: item.kind,
        tokens: item.tokens,
        preview: item.preview,
        ...(full ? { content: item.content } : {}),
      })),
    })),
    end: turn.end ?? null,
    usage: turn.usage,
    cost: turn.cost,
  }))
}

// 旧会话磁盘里已落盘的双计 inputTotal 不改写原文，只在构建报告视图前按每轮 baseUrl（旧账本缺该字段时回退当前同 provider 配置）修正。
async function reconcileReportUsage(entries, { baseUrl: baseUrlOverride, usageInputIncludesCache: overrideInputIncludesCache }: any = {}) {
  let runtimeConfig: any = {}
  if (baseUrlOverride === undefined || overrideInputIncludesCache === undefined) {
    // 配置读取失败不阻塞报告导出，退化为仅按事件自带字段修正。
    runtimeConfig = await loadConfig().catch(() => ({} as any)) as any
  }
  const fallbackBaseUrl = baseUrlOverride ?? runtimeConfig.baseUrl
  const inputIncludesCache = overrideInputIncludesCache ?? runtimeConfig.usageInputIncludesCache ?? 'auto'
  const currentProvider = runtimeConfig.provider ?? null
  const requestBaseUrl = new Map()
  const turnProvider = new Map()
  for (const entry of entries) {
    if (entry.event === 'turn_start') turnProvider.set(entry.turn, entry.provider ?? null)
    if (entry.event === 'model_request' && entry.baseUrl) requestBaseUrl.set(`${entry.turn}:${entry.round}`, entry.baseUrl)
  }
  return entries.map(entry => {
    if (entry.event !== 'model_response' || !entry.usage) return entry
    const recordedUrl = entry.baseUrl ?? requestBaseUrl.get(`${entry.turn}:${entry.round}`)
    const turnMatchesProvider = !currentProvider || turnProvider.get(entry.turn) === currentProvider
    const baseUrl = recordedUrl ?? (turnMatchesProvider ? fallbackBaseUrl : null)
    const usage = reconcileUsageForReport(entry.usage, { baseUrl, inputIncludesCache })
    return usage === entry.usage ? entry : { ...entry, usage }
  })
}

export async function buildReport({ cwd = process.cwd(), id = null, file = null, turn = null, format = 'why', full = false, includeContent = false, baseUrl: baseUrlOverride, usageInputIncludesCache: overrideInputIncludesCache }: any = {}) {
  const resolved = file
    ? { id: id ?? path.basename(file).replace(/\.jsonl$/, ''), workspace: cwd, file }
    : await resolveSession(cwd, id)
  if (!(await exists(resolved.file))) {
    const json = {
      session: resolved.id,
      workspace: resolved.workspace,
      cwd: resolved.workspace,
      model: '',
      totals: { usage: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, inputTotal: 0, known: false }, cost: null, rounds: 0, tools: 0 },
      turns: [],
    }
    return { resolved, entries: [], turns: [], text: '（这个会话还没有账本记录）\n', json }
  }
  const events = await readSessionFile(resolved.file)
  const entries = await reconcileReportUsage(events.filter(event => event?.type === 'ledger'), { baseUrl: baseUrlOverride, usageInputIncludesCache: overrideInputIncludesCache })
  const allTurns = groupTurns(entries)
  const turns = turn === null ? allTurns : allTurns.filter(item => item.turn === Number(turn))
  if (turn !== null && turns.length === 0) {
    throw new Error(`会话 ${resolved.id} 没有第 ${turn} 轮的记录（现有 ${allTurns.length} 轮）`)
  }

  const meta = {
    session: resolved.id,
    workspace: resolved.workspace,
    cwd: resolved.workspace,
    model: allTurns[0]?.start?.model ?? '',
  }
  const totals = sessionTotals(turns)
  const json = { ...meta, totals, turns: plainTurns(turns, { full }) }

  if (format === 'json') return { resolved, entries, turns, json, text: `${JSON.stringify(json, null, 2)}\n` }
  if (format === 'md') return { resolved, entries, turns, json, text: renderMarkdown(turns, meta) }
  if (format === 'patch') return { resolved, entries, turns, json, text: renderPatch(turns) }
  if (format === 'replay') {
    return { resolved, entries, turns, json, text: renderReplay(entries, { turn: turn === null ? null : Number(turn), full }) }
  }
  if (format === 'otlp') {
    const trace = buildTraceExport(entries, { session: resolved.id, workspace: resolved.workspace, includeContent: includeContent === true })
    return { resolved, entries, turns, json, trace, text: `${JSON.stringify(trace, null, 2)}\n` }
  }
  if (entries.length === 0) {
    return {
      resolved,
      entries,
      turns,
      json,
      text: `session ${resolved.id}\n（这个会话没有账本记录：它是在账本功能之前写入的）\n`,
    }
  }
  return { resolved, entries, turns, json, text: renderWhy(turns, { ...meta, full }) }
}

export async function runLedgerCommand(action, opts: any = {}) {
  const cwd = opts.cwd ?? process.cwd()
  const format = action === 'replay' ? 'replay' : opts.json ? 'json' : opts.format ?? 'why'
  const turn = opts.turn === undefined || opts.turn === null || opts.turn === '' ? null : Number(opts.turn)
  if (turn !== null && (!Number.isInteger(turn) || turn < 1)) {
    throw new Error('--turn 需要从 1 开始的正整数')
  }

  const report = await buildReport({ cwd, id: opts._[1] ?? null, turn, format, full: Boolean(opts.full), includeContent: Boolean(opts.includeContent) })
  const text = report.text
  if (opts.out) {
    const target = path.resolve(cwd, String(opts.out))
    await writeFile(target, text, 'utf8')
    process.stdout.write(`Wrote ${target}\n`)
    return 0
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  return 0
}
