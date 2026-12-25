// SessionDigest[] → InsightsReport：效率、失败、习惯、时间桶与趋势。
// 全部是计数与结构化 token，不含任何用户或助手原文。

import { bucketKey, dayIndex, round } from './util.ts'
import { isDenial } from './digest.ts'
import { compareWindows, countBy, stats, topOf } from './metrics.ts'
import { inputTotalOf } from '../ledger.ts'

export const INSIGHTS_VERSION = 1

// 缓存命中按“总输入”汇总，不按回合平均：平均会把只有一次命中的大回合稀释掉。
function cache(turns) {
  const withUsage = turns.filter(turn => turn.usage?.known)
  let cacheRead = 0
  let cacheWrite = 0
  let inputTotal = 0
  for (const turn of withUsage) {
    cacheRead += Number(turn.usage.cacheRead) || 0
    cacheWrite += Number(turn.usage.cacheWrite) || 0
    inputTotal += inputTotalOf(turn.usage)
  }
  return {
    turns: withUsage.length,
    cacheRead,
    cacheWrite,
    inputTotal,
    hitRate: inputTotal > 0 ? round(Math.min(1, cacheRead / inputTotal), 4) : null,
  }
}

function efficiency(turns) {
  const currencies = new Set()
  let costTotal = 0
  let costKnown = false
  for (const turn of turns) {
    if (!turn.cost) continue
    costKnown = true
    currencies.add(turn.cost.currency ?? '')
    costTotal += turn.cost.total ?? 0
  }
  return {
    roundsPerTurn: stats(turns.map(turn => turn.rounds)),
    tokensPerTurn: stats(turns.filter(turn => turn.usage?.known).map(turn => turn.usage.total)),
    cache: cache(turns),
    durationMsPerTurn: stats(turns.map(turn => turn.durationMs)),
    costPerTurn: costKnown && currencies.size === 1
      ? { total: round(costTotal, 6), currency: [...currencies][0] }
      : null,
    compactions: {
      count: turns.reduce((total, turn) => total + turn.compactions, 0),
      turns: turns.filter(turn => turn.compactions > 0).length,
      evictedMessages: turns.reduce((total, turn) => total + turn.evictedMessages, 0),
    },
    status: Object.fromEntries(countBy(turns, turn => turn.status)),
    endReasons: Object.fromEntries(countBy(turns, turn => turn.endReason)),
  }
}

function failure(turns) {
  const tools = new Map()
  const signatures = new Map()
  const denials = {}
  const verbs = new Map()
  const examples = []
  let denialTotal = 0
  let duplicateCalls = 0
  let duplicateTurns = 0
  let editCount = 0
  let editTurns = 0
  const editSessions = new Set()

  for (const turn of turns) {
    if (turn.duplicates > 0) {
      duplicateCalls += turn.duplicates
      duplicateTurns += 1
    }
    if (turn.editWithoutRead > 0) {
      editCount += turn.editWithoutRead
      editTurns += 1
      editSessions.add(turn.session)
    }
    for (const call of turn.calls) {
      const tool = tools.get(call.name) ?? {
        name: call.name, calls: 0, errors: 0, denied: 0, hookBlocked: 0, inputErrors: 0, durationMs: 0, bytes: 0,
      }
      tool.calls += 1
      tool.durationMs += call.durationMs
      tool.bytes += call.bytes
      if (!call.ok) tool.errors += 1
      if (isDenial(call.blockedBy)) {
        tool.denied += 1
        denialTotal += 1
        denials[call.blockedBy] = (denials[call.blockedBy] ?? 0) + 1
      }
      if (call.blockedBy === 'hook' || call.blockedBy === 'hook_ask') tool.hookBlocked += 1
      if (call.blockedBy === 'input_error') tool.inputErrors += 1
      tools.set(call.name, tool)

      if (call.verb) {
        const verb = verbs.get(call.verb) ?? { verb: call.verb, calls: 0, errors: 0 }
        verb.calls += 1
        if (!call.ok) verb.errors += 1
        verbs.set(call.verb, verb)
      }

      if (!call.ok && call.errorSig) {
        const entry = signatures.get(call.errorSig) ?? {
          sig: call.errorSig, cls: call.errorClass, count: 0, sessions: new Set(), tools: new Set(), example: null,
        }
        entry.count += 1
        entry.sessions.add(turn.session)
        entry.tools.add(call.name)
        if (!entry.example) entry.example = { session: turn.session, turn: turn.turn }
        signatures.set(call.errorSig, entry)
      }

      if (!call.ok && call.blockedBy === 'error' && (call.name === 'Edit' || call.name === 'Write') && call.target) {
        if (examples.length < 5) examples.push({ session: turn.session, turn: turn.turn, file: call.target })
      }
    }
  }

  return {
    tools: [...tools.values()]
      .map(tool => ({
        ...tool,
        errorRate: tool.calls ? round(tool.errors / tool.calls, 4) : 0,
        meanDurationMs: tool.calls ? Math.round(tool.durationMs / tool.calls) : 0,
      }))
      .sort((a, b) => b.errors - a.errors || b.calls - a.calls || a.name.localeCompare(b.name)),
    signatures: [...signatures.values()]
      .map(entry => ({
        sig: entry.sig,
        cls: entry.cls,
        count: entry.count,
        sessions: entry.sessions.size,
        sessionIds: [...entry.sessions].sort().slice(0, 5),
        tools: [...entry.tools].sort(),
        example: entry.example,
      }))
      .sort((a, b) => b.count - a.count || a.sig.localeCompare(b.sig)),
    denials: { total: denialTotal, byReason: denials },
    duplicates: { calls: duplicateCalls, turns: duplicateTurns },
    editWithoutRead: { count: editCount, turns: editTurns, sessions: editSessions.size, examples },
    bashVerbs: [...verbs.values()]
      .map(item => ({ ...item, errorRate: item.calls ? round(item.errors / item.calls, 4) : 0 }))
      .sort((a, b) => b.calls - a.calls || a.verb.localeCompare(b.verb)),
  }
}

function usageOf(turns) {
  const enabledSkills = new Set()
  const enabledMcp = new Set()
  const usedSkills = new Map()
  const usedMcp = new Map()

  for (const turn of turns) {
    for (const name of turn.skills ?? []) enabledSkills.add(name)
    for (const name of turn.mcp ?? []) enabledMcp.add(name)
    for (const call of turn.calls) {
      if (call.name === 'Skill' && call.key) {
        const entry = usedSkills.get(call.key) ?? { name: call.key, calls: 0, sessions: new Set() }
        entry.calls += 1
        entry.sessions.add(turn.session)
        usedSkills.set(call.key, entry)
      }
      const server = call.name.startsWith('mcp__') ? call.name.split('__')[1] : ''
      if (server) {
        const entry = usedMcp.get(server) ?? { name: server, calls: 0, sessions: new Set() }
        entry.calls += 1
        entry.sessions.add(turn.session)
        usedMcp.set(server, entry)
      }
    }
  }

  const used = map =>
    [...map.values()].map(entry => ({ name: entry.name, calls: entry.calls, sessions: entry.sessions.size }))
  return {
    skills: {
      enabled: [...enabledSkills].sort(),
      used: used(usedSkills).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)),
      unused: [...enabledSkills].filter(name => !usedSkills.has(name)).sort(),
    },
    mcp: {
      enabled: [...enabledMcp].sort(),
      used: used(usedMcp).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)),
      unused: [...enabledMcp].filter(name => !usedMcp.has(name)).sort(),
    },
  }
}

function habits(turns) {
  const files = new Map()
  const exts = new Map()
  const verbs = new Map()
  for (const turn of turns) {
    for (const call of turn.calls) {
      if (call.target && call.target !== '<outside>') {
        const entry = files.get(call.target) ?? { path: call.target, reads: 0, writes: 0, edits: 0, total: 0 }
        if (call.name === 'Read') entry.reads += 1
        else if (call.name === 'Write') entry.writes += 1
        else if (call.name === 'Edit') entry.edits += 1
        entry.total += 1
        files.set(call.target, entry)
        const ext = call.target.includes('.') ? call.target.slice(call.target.lastIndexOf('.')) : ''
        if (ext) exts.set(ext, (exts.get(ext) ?? 0) + 1)
      }
      if (call.verb) verbs.set(call.verb, (verbs.get(call.verb) ?? 0) + 1)
    }
  }

  const lessons = new Map()
  let injectedTurns = 0
  let memoryEntries = 0
  let truncatedTurns = 0
  let rankedTurns = 0
  for (const turn of turns) {
    memoryEntries += turn.memory?.count ?? 0
    if (turn.memory?.truncated) truncatedTurns += 1
    if (turn.memory?.ranked) rankedTurns += 1
    if ((turn.lessons ?? []).length) injectedTurns += 1
    for (const id of turn.lessons ?? []) lessons.set(id, (lessons.get(id) ?? 0) + 1)
  }

  return {
    files: [...files.values()].sort((a, b) => b.total - a.total || a.path.localeCompare(b.path)).slice(0, 10),
    exts: topOf(exts, 8).map(item => ({ ext: item.key, count: item.count })),
    verbs: topOf(verbs, 8).map(item => ({ verb: item.key, count: item.count })),
    ...usageOf(turns),
    modes: topOf(countBy(turns, turn => turn.mode), 6).map(item => ({ mode: item.key, turns: item.count })),
    models: topOf(countBy(turns, turn => turn.model), 6).map(item => ({ model: item.key, turns: item.count })),
    memory: {
      meanEntries: turns.length ? round(memoryEntries / turns.length, 2) : 0,
      truncatedTurns,
      rankedTurns,
    },
    lessons: {
      injectedTurns,
      ids: [...lessons.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([id, count]) => ({ id, turns: count })),
    },
  }
}

function bucketsOf(turns, unit) {
  const map = new Map()
  for (const turn of turns) {
    const key = bucketKey(turn.ts, unit)
    if (!key) continue
    const bucket = map.get(key) ?? { key, turns: 0, rounds: 0, tokens: 0, errors: 0, stalls: 0, compactions: 0 }
    bucket.turns += 1
    bucket.rounds += turn.rounds
    bucket.tokens += turn.usage?.total ?? 0
    bucket.errors += turn.calls.filter(call => !call.ok).length
    bucket.stalls += turn.endReason === 'stalled' ? 1 : 0
    bucket.compactions += turn.compactions
    map.set(key, bucket)
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key))
}

function allTurns(digests) {
  return digests
    .filter(digest => digest.ledger)
    .flatMap(digest => digest.turns.map(turn => ({ ...turn, session: digest.session })))
}

export function splitWindows(digests, { now = 0, days = 14 }: any = {}) {
  const turns = allTurns(digests)
  const stamps = turns.map(turn => dayIndex(turn.ts)).filter(index => index !== null)
  const reference = now > 0 ? dayIndex(now) : stamps.length ? Math.max(...stamps) : null
  if (reference === null) return { recent: [], prior: [], from: '', to: '', priorFrom: '', priorTo: '' }
  const recentFrom = reference - days + 1
  const priorFrom = recentFrom - days
  const day = 86_400_000
  return {
    recent: turns.filter(turn => {
      const index = dayIndex(turn.ts)
      return index !== null && index >= recentFrom && index <= reference
    }),
    prior: turns.filter(turn => {
      const index = dayIndex(turn.ts)
      return index !== null && index >= priorFrom && index < recentFrom
    }),
    from: bucketKey(new Date(recentFrom * day).toISOString()),
    to: bucketKey(new Date(reference * day).toISOString()),
    priorFrom: bucketKey(new Date(priorFrom * day).toISOString()),
    priorTo: bucketKey(new Date((recentFrom - 1) * day).toISOString()),
  }
}

export function aggregateInsights(digests, { now = 0, days = 14, skipped = 0 }: any = {}) {
  const turns = allTurns(digests)
  const timestamps = turns.map(turn => turn.ts).filter(Boolean).sort()
  const windows = splitWindows(digests, { now, days })

  return {
    v: INSIGHTS_VERSION,
    generatedAt: now > 0 ? new Date(now).toISOString() : '',
    sample: {
      sessions: digests.filter(digest => digest.ledger).length,
      ledgerlessSessions: digests.filter(digest => !digest.ledger).length,
      skippedFiles: skipped,
      turns: turns.length,
      rounds: turns.reduce((total, turn) => total + turn.rounds, 0),
      calls: turns.reduce((total, turn) => total + turn.calls.length, 0),
      firstTs: timestamps[0] ?? '',
      lastTs: timestamps[timestamps.length - 1] ?? '',
    },
    efficiency: efficiency(turns),
    failure: failure(turns),
    habits: habits(turns),
    buckets: { day: bucketsOf(turns, 'day'), week: bucketsOf(turns, 'week') },
    trend: {
      days,
      recent: { from: windows.from, to: windows.to, turns: windows.recent.length },
      prior: { from: windows.priorFrom, to: windows.priorTo, turns: windows.prior.length },
      rows: compareWindows(windows.recent, windows.prior),
    },
  }
}
