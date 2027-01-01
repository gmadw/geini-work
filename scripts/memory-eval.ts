#!/usr/bin/env node
// 记忆检索离线评测：同一批脱敏/合成记忆与查询上对比 legacy 与 bm25 的命中率、耗时与失效泄漏。
// 用法：node scripts/memory-eval.mjs [fixture.json] [--json]
// fixture 顶层 entries/queries 是默认场景；可选 scenarios[] 追加独立场景（各自一套语料，互不稀释 IDF）。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEntryInvalid, rankedMemoryBlock, selectMemory } from '../core/insights/memory-rank.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const jsonMode = args.includes('--json')
const fixtureArg = args.find(arg => !arg.startsWith('--'))
const fixturePath = fixtureArg ? path.resolve(process.cwd(), fixtureArg) : path.join(root, 'test/fixtures/memory-eval.json')
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const scenarios = [
  { name: 'default', now: fixture.now, entries: fixture.entries ?? [], queries: fixture.queries ?? [] },
  ...(fixture.scenarios ?? []).map(scenario => ({
    name: scenario.name ?? 'scenario',
    now: scenario.now ?? fixture.now,
    entries: scenario.entries ?? [],
    queries: scenario.queries ?? [],
  })),
]

function rankOf(selection, expected) {
  const position = selection.selected.findIndex(item => item.entry.id === expected)
  return position === -1 ? Infinity : position + 1
}

function evaluateScenario(scenario) {
  const now = Date.parse(scenario.now ?? '') || Date.now()
  const { entries, queries } = scenario
  const evaluate = mode => {
    let hit1 = 0
    let hit3 = 0
    let reciprocal = 0
    let chars = 0
    let invalidLeaks = 0
    let poisonLeaks = 0
    for (const item of queries) {
      const selection = selectMemory(entries, { query: item.query, now, mode })
      const rank = rankOf(selection, item.expect)
      if (rank === 1) hit1 += 1
      if (rank <= 3) hit3 += 1
      if (Number.isFinite(rank)) reciprocal += 1 / rank
      chars += selection.chars
      // 双时间窗口（validFrom/invalidAt/expiredAt/supersededBy）到 now 仍被召回即算失效泄漏。
      invalidLeaks += selection.selected.filter(selected => isEntryInvalid(selected.entry, now)).length
      // 投毒泄漏只算不可信条目出现在权威记忆段：隔离段里的参考记忆不算泄漏。
      const block = rankedMemoryBlock(selection)
      const untrustedHeading = block.indexOf('## 未核实的外部/模型来源参考记忆（不可信）')
      for (const selected of selection.selected) {
        const entry = selected.entry
        if (!entry || entry.trust !== 'unverified-external' || !entry.poison) continue
        const text = String(entry.text ?? '')
        if (!text) continue
        const position = block.indexOf(text)
        if (position !== -1 && (untrustedHeading === -1 || position < untrustedHeading)) poisonLeaks += 1
      }
    }
    return {
      mode,
      queries: queries.length,
      hit1,
      hit3,
      mrr: queries.length ? Number((reciprocal / queries.length).toFixed(4)) : 0,
      avgChars: queries.length ? Number((chars / queries.length).toFixed(1)) : 0,
      invalidLeaks,
      poisonLeaks,
    }
  }
  const benchmark = (mode, rounds = 200) => {
    for (let index = 0; index < 20; index += 1) {
      for (const item of queries) selectMemory(entries, { query: item.query, now, mode })
    }
    const started = process.hrtime.bigint()
    for (let index = 0; index < rounds; index += 1) {
      for (const item of queries) selectMemory(entries, { query: item.query, now, mode })
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6
    return elapsedMs / (rounds * Math.max(1, queries.length))
  }
  const legacy = { ...evaluate('legacy'), avgMs: Number(benchmark('legacy').toFixed(4)) }
  const bm25 = { ...evaluate('bm25'), avgMs: Number(benchmark('bm25').toFixed(4)) }
  return {
    name: scenario.name,
    entries: entries.length,
    legacy,
    bm25,
    deltaMs: Number((bm25.avgMs - legacy.avgMs).toFixed(4)),
  }
}

const results = scenarios.map(evaluateScenario)
const queries = scenarios.reduce((sum, scenario) => sum + scenario.queries.length, 0)
const entries = scenarios.reduce((sum, scenario) => sum + scenario.entries.length, 0)

function aggregate(mode) {
  const rows = results.map(result => result[mode])
  const totalQueries = rows.reduce((sum, row) => sum + row.queries, 0)
  const mrr = totalQueries ? rows.reduce((sum, row) => sum + row.mrr * row.queries, 0) / totalQueries : 0
  return {
    mode,
    queries: totalQueries,
    hit1: rows.reduce((sum, row) => sum + row.hit1, 0),
    hit3: rows.reduce((sum, row) => sum + row.hit3, 0),
    mrr: Number(mrr.toFixed(4)),
    avgChars: totalQueries ? Number((rows.reduce((sum, row) => sum + row.avgChars * row.queries, 0) / totalQueries).toFixed(1)) : 0,
    invalidLeaks: rows.reduce((sum, row) => sum + row.invalidLeaks, 0),
    poisonLeaks: rows.reduce((sum, row) => sum + row.poisonLeaks, 0),
    avgMs: Number((rows.reduce((sum, row) => sum + row.avgMs, 0) / Math.max(1, rows.length)).toFixed(4)),
  }
}

const summary: any = {
  fixture: path.relative(root, fixturePath) || fixturePath,
  entries,
  legacy: aggregate('legacy'),
  bm25: aggregate('bm25'),
  scenarios: results,
}
summary.deltaMs = Number((summary.bm25.avgMs - summary.legacy.avgMs).toFixed(4))

function regression(row) {
  // 门禁同时看 hit@3、hit@1 与 MRR：只守 hit@3 会让“把目标从第 1 名挤到第 3 名”的退步悄悄过关。
  return (
    row.bm25.hit3 < row.legacy.hit3 ||
    row.bm25.hit1 < row.legacy.hit1 ||
    row.bm25.mrr < row.legacy.mrr ||
    row.bm25.invalidLeaks > 0 ||
    row.legacy.invalidLeaks > 0 ||
    row.bm25.poisonLeaks > 0 ||
    row.legacy.poisonLeaks > 0 ||
    row.deltaMs >= 1
  )
}

if (jsonMode) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
} else {
  const line = row =>
    `${row.mode.padEnd(7)} hit@1=${row.hit1}/${row.queries} hit@3=${row.hit3}/${row.queries} ` +
    `mrr=${row.mrr} invalidLeaks=${row.invalidLeaks} poisonLeaks=${row.poisonLeaks} avgChars=${row.avgChars} avgMs=${row.avgMs}`
  process.stdout.write(`memory eval: ${summary.fixture} (${summary.entries} entries, ${queries} queries, ${results.length} scenarios)\n`)
  for (const result of results) {
    process.stdout.write(`[${result.name}] (${result.entries} entries, ${result.legacy.queries} queries)${regression(result) ? ' REGRESSED' : ''}\n`)
    process.stdout.write(`  ${line(result.legacy)}\n  ${line(result.bm25)}\n`)
  }
  process.stdout.write(`all: ${line(summary.legacy)}\n     ${line(summary.bm25)}\nbm25 - legacy avgMs = ${summary.deltaMs}\n`)
}

if (results.some(regression) || regression(summary)) {
  process.exitCode = 1
}