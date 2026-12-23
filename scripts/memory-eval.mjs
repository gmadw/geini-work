#!/usr/bin/env node
// 记忆检索离线评测：同一批脱敏/合成记忆与查询上对比 legacy 与 bm25 的命中率、耗时与失效泄漏。
// 用法：node scripts/memory-eval.mjs [fixture.json] [--json]

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectMemory } from '../core/insights/memory-rank.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const jsonMode = args.includes('--json')
const fixtureArg = args.find(arg => !arg.startsWith('--'))
const fixturePath = fixtureArg ? path.resolve(process.cwd(), fixtureArg) : path.join(root, 'test/fixtures/memory-eval.json')
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const now = Date.parse(fixture.now ?? '') || Date.now()
const entries = fixture.entries ?? []
const queries = fixture.queries ?? []

function rankOf(selection, expected) {
  const position = selection.selected.findIndex(item => item.entry.id === expected)
  return position === -1 ? Infinity : position + 1
}

function evaluate(mode) {
  let hit1 = 0
  let hit3 = 0
  let reciprocal = 0
  let chars = 0
  let invalidLeaks = 0
  for (const item of queries) {
    const selection = selectMemory(entries, { query: item.query, now, mode })
    const rank = rankOf(selection, item.expect)
    if (rank === 1) hit1 += 1
    if (rank <= 3) hit3 += 1
    if (Number.isFinite(rank)) reciprocal += 1 / rank
    chars += selection.chars
    invalidLeaks += selection.selected.filter(selected => selected.entry.invalidAt || selected.entry.supersededBy).length
  }
  return {
    mode,
    queries: queries.length,
    hit1,
    hit3,
    mrr: queries.length ? Number((reciprocal / queries.length).toFixed(4)) : 0,
    avgChars: queries.length ? Number((chars / queries.length).toFixed(1)) : 0,
    invalidLeaks,
  }
}

function benchmark(mode, rounds = 200) {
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

const summary = {
  fixture: path.relative(root, fixturePath) || fixturePath,
  entries: entries.length,
  legacy: { ...evaluate('legacy'), avgMs: Number(benchmark('legacy').toFixed(4)) },
  bm25: { ...evaluate('bm25'), avgMs: Number(benchmark('bm25').toFixed(4)) },
}
summary.deltaMs = Number((summary.bm25.avgMs - summary.legacy.avgMs).toFixed(4))

if (jsonMode) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
} else {
  const line = row =>
    `${row.mode.padEnd(7)} hit@1=${row.hit1}/${row.queries} hit@3=${row.hit3}/${row.queries} ` +
    `mrr=${row.mrr} invalidLeaks=${row.invalidLeaks} avgChars=${row.avgChars} avgMs=${row.avgMs}`
  process.stdout.write(`memory eval: ${summary.fixture} (${summary.entries} entries, ${queries.length} queries)\n`)
  process.stdout.write(`${line(summary.legacy)}\n${line(summary.bm25)}\n`)
  process.stdout.write(`bm25 - legacy avgMs = ${summary.deltaMs}\n`)
}

if (summary.bm25.hit3 < summary.legacy.hit3 || summary.bm25.invalidLeaks > 0 || summary.deltaMs >= 1) {
  process.exitCode = 1
}