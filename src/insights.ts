// AI生成
// 跨会话洞察的 IO 适配：扫会话文件、按 mtime+size 复用 digest、生成报告。
// 纯计算都在 core/insights/**，这里只负责读盘、缓存与命令输出。

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { projectStateDir } from './config.ts'
import { listProjectDirs, listSessionIds, readWorkspace } from './workspace-state.ts'
import { readLedgerEvents } from './ledger.ts'
import { DIGEST_VERSION, digestSession } from '../core/insights/digest.ts'
import { aggregateInsights } from '../core/insights/aggregate.ts'
import { distillLessons } from '../core/insights/lessons.ts'
import { mergeVerifiedRepairs } from '../core/insights/repairs.ts'
import { measureEffects } from '../core/insights/effect.ts'
import { pendingCandidates } from '../core/insights/candidates.ts'
import { renderInsightsMarkdown, renderInsightsText } from '../core/insights/render.ts'
import { proposeCandidates, loadCandidates } from './memory-candidates.ts'
import { loadMemory } from './memory.ts'

const CACHE_FILE = 'insights-cache.json'
const CACHE_VERSION = 1
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 32 * 1024 * 1024

export function insightsCacheFile(cwd) {
  return path.join(projectStateDir(cwd), CACHE_FILE)
}

// 经验只在 geini insights / /insights 时重算；会话启动只读缓存，不扫会话文件。
export async function loadLessons(cwd) {
  try {
    const parsed = JSON.parse(await readFile(insightsCacheFile(cwd), 'utf8'))
    return Array.isArray(parsed?.lessons) ? parsed.lessons : []
  } catch {
    // 还没有缓存就是还没有经验：正常状态，不是错误。
    return []
  }
}

export async function loadRepairs(cwd) {
  try {
    const parsed = JSON.parse(await readFile(insightsCacheFile(cwd), 'utf8'))
    return Array.isArray(parsed?.repairs) ? parsed.repairs : []
  } catch {
    return []
  }
}

async function saveLessons(cwd, lessons, now, repairs) {
  const file = insightsCacheFile(cwd)
  let parsed
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 没有缓存文件时由 loadDigests 刚写过；这里读不到就放弃写回，不影响本次报告。
    return
  }
  parsed.lessons = lessons
  parsed.lessonsGeneratedAt = new Date(now).toISOString()
  await writeCache(file, {
    files: parsed.files ?? {},
    lessons,
    repairs,
    lessonsGeneratedAt: parsed.lessonsGeneratedAt,
  })
}

// 会话结束时顺手刷新一次经验缓存：尽力而为、失败不影响退出，也不碰 memory.md。
// 6 小时内的缓存直接跳过，避免每次退出都重扫会话文件。
export async function refreshInsights({ cwd = process.cwd(), maxAgeMs = 6 * 3600 * 1000, now = Date.now() }: any = {}) {
  try {
    let generatedAt = 0
    try {
      const parsed = JSON.parse(await readFile(insightsCacheFile(cwd), 'utf8'))
      generatedAt = Date.parse(parsed?.lessonsGeneratedAt ?? '') || 0
    } catch {
      // 没有缓存文件就是从没算过：继续往下刷新。
    }
    if (generatedAt && now - generatedAt < maxAgeMs) return { refreshed: false, reason: 'fresh' }

    const { digests, stats } = await loadDigests({ cwd })
    const lessons = distillLessons(digests, { now })
    await saveLessons(cwd, lessons, now, mergeVerifiedRepairs(digests))
    return { refreshed: true, lessons: lessons.length, stats }
  } catch (error) {
    // 刷新是旁路：磁盘忙、权限问题都不该让一次正常会话变成失败退出。
    return { refreshed: false, reason: error.message }
  }
}

// 注入前需要的全部上下文：经验、被拒绝的 id、已经写进记忆的 id。
export async function lessonContext(cwd) {
  const [lessons, candidates, memory] = await Promise.all([
    loadLessons(cwd),
    loadCandidates(cwd),
    loadMemory(cwd),
  ])
  return {
    lessons,
    suppressed: candidates.rejected.map(item => item.id),
    inMemory: memory
      .filter(entry => (entry.tags ?? []).includes('lesson'))
      .flatMap(entry => (entry.tags ?? []).filter(tag => tag !== 'lesson')),
  }
}

async function readCache(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (parsed?.version !== CACHE_VERSION || !parsed.files || typeof parsed.files !== 'object') {
      return { files: {} }
    }
    return { files: parsed.files }
  } catch {
    // 缓存缺失或损坏都当没有：digest 是纯函数，重算一遍即可，不需要报错。
    return { files: {} }
  }
}

async function writeCache(file, payload) {
  const dir = path.dirname(file)
  const temp = path.join(dir, `.${CACHE_FILE}.${process.pid}.tmp`)
  await mkdir(dir, { recursive: true })
  await writeFile(
    temp,
    `${JSON.stringify({ version: CACHE_VERSION, generatedAt: new Date().toISOString(), ...payload }, null, 2)}\n`,
    'utf8',
  )
  await rename(temp, file)
}

async function pickSessionFiles(projectDir, { maxSessions, maxBytes }) {
  const ids = await listSessionIds(projectDir)
  const files = []
  for (const id of ids) {
    const file = path.join(projectDir, 'sessions', `${id}.jsonl`)
    try {
      const info = await stat(file)
      files.push({ id, file, mtimeMs: info.mtimeMs, bytes: info.size })
    } catch {
      // 目录列表与磁盘不同步（会话刚被删）：跳过，不影响其余样本。
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const picked = []
  let skipped = 0
  let total = 0
  for (const item of files) {
    if (picked.length >= maxSessions) break
    if (item.bytes > MAX_FILE_BYTES) {
      skipped += 1
      continue
    }
    if (picked.length > 0 && total + item.bytes > maxBytes) break
    picked.push(item)
    total += item.bytes
  }
  return { picked, skipped }
}

export async function loadDigests({
  cwd = process.cwd(),
  all = false,
  maxSessions = 60,
  maxBytes = MAX_TOTAL_BYTES,
  cache = true,
}: any = {}) {
  const targets = all
    ? await Promise.all(
        (await listProjectDirs()).map(async dir => ({ projectDir: dir, workspace: (await readWorkspace(dir)) ?? '' })),
      )
    : [{ projectDir: projectStateDir(cwd), workspace: path.resolve(cwd) }]

  const digests = []
  const stats = { files: 0, reused: 0, recomputed: 0, skipped: 0, ledgerless: 0 }

  for (const target of targets) {
    const cacheFile = path.join(target.projectDir, CACHE_FILE)
    const cached = cache ? await readCache(cacheFile) : { files: {} }
    const { picked, skipped } = await pickSessionFiles(target.projectDir, { maxSessions, maxBytes })
    stats.skipped += skipped
    const next = {}

    for (const item of picked) {
      stats.files += 1
      const hit = cached.files[item.id]
      if (hit && hit.mtimeMs === item.mtimeMs && hit.bytes === item.bytes && hit.digest?.v === DIGEST_VERSION) {
        stats.reused += 1
        next[item.id] = hit
        digests.push(hit.digest)
        continue
      }
      let events
      try {
        events = await readLedgerEvents(item.file)
      } catch {
        stats.skipped += 1
        continue
      }
      const digest = digestSession(events, {
        session: item.id,
        workspace: target.workspace,
        mtimeMs: item.mtimeMs,
        bytes: item.bytes,
      })
      stats.recomputed += 1
      if (!digest.ledger) stats.ledgerless += 1
      next[item.id] = { mtimeMs: item.mtimeMs, bytes: item.bytes, digest }
      digests.push(digest)
    }

    if (cache) await writeCache(cacheFile, { files: next })
  }

  return { digests, stats }
}

export async function buildInsights({
  cwd = process.cwd(),
  all = false,
  days = 14,
  maxSessions = 60,
  cache = true,
  propose = false,
  now = Date.now(),
}: any = {}) {
  const { digests, stats } = await loadDigests({ cwd, all, maxSessions, cache })
  const report = aggregateInsights(digests, { now, days, skipped: stats.skipped })
  const lessons = distillLessons(digests, { now })
  const effects = measureEffects(digests, lessons)
  // 经验写回缓存，下一次会话启动只读缓存就能注入，不必重扫会话。
  if (cache) await saveLessons(cwd, lessons, now, mergeVerifiedRepairs(digests))
  // propose 只写候选文件：报告本身不该改动长期记忆。
  const proposed = propose ? await proposeCandidates(cwd, lessons, { now }) : null
  const candidates = proposed ? pendingCandidates(proposed.state) : []

  return {
    report,
    digests,
    stats,
    lessons,
    effects,
    candidates,
    pending: candidates.length,
    text: renderInsightsText(report, { lessons, effects, pending: candidates.length }),
    markdown: renderInsightsMarkdown(report, { lessons, effects, candidates }),
    json: { ...report, lessons, effects },
  }
}

// 离线整固：不调用任何模型，只把会话蒸馏成经验并送进候选队列。
// 候选队列不是 memory.md——没有显式 accept，什么都不会进热层，所以可以放心交给 cron 定时跑。
export async function consolidateMemory({ cwd = process.cwd(), maxSessions = 60, now = Date.now() }: any = {}) {
  const { digests, stats } = await loadDigests({ cwd, maxSessions })
  const lessons = distillLessons(digests, { now })
  await saveLessons(cwd, lessons, now, mergeVerifiedRepairs(digests))
  const proposed = await proposeCandidates(cwd, lessons, { now })
  return {
    sessions: stats.files,
    lessons: lessons.length,
    added: proposed.added,
    updated: proposed.updated,
    suppressed: proposed.suppressed,
    pending: proposed.pending,
  }
}

function positiveInt(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number <= 0) throw new Error(`${name} 需要正整数，收到 "${value}"`)
  return number
}

export async function runInsightsCommand(action, opts: any = {}) {
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const result = await buildInsights({
    cwd,
    all: opts.all === true,
    days: positiveInt(opts.days, 14, '--days'),
    maxSessions: positiveInt(opts.sessions, 60, '--sessions'),
    cache: opts.noCache !== true,
    propose: true,
  })
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result.json, null, 2)}\n`)
    return 0
  }
  process.stdout.write(result.text)
  return 0
}
