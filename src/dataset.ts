// 轨迹数据集导出的宿主适配：定位会话文件、加载账本事件并写出脱敏 JSONL / shadow cases / memory-eval fixture。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectEnvSecretValues } from '../core/tool-output.ts'
import { buildTrajectoryRecords, datasetStats, isVerifiedOutcome, sanitizeDatasetText } from '../core/dataset.ts'
import { trajectoryToMemoryFixture, trajectoryToShadowCases } from '../core/dataset-formats.ts'
import { sessionArtifactsDir } from './config.ts'
import { writeFileAtomic } from './fs-atomic.ts'
import { Session } from './session.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXPORT_FORMATS = ['trajectory', 'shadow', 'memory-eval']
const SPLIT_VALUES = ['train', 'holdout']

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function locateSessions({ cwd, sessionIds, all, limit }) {
  if (Array.isArray(sessionIds) && sessionIds.length) {
    const located = []
    for (const id of sessionIds) {
      const found = await Session.findWorkspace(id, { currentCwd: cwd }).catch(() => null)
      located.push({ id, workspace: found?.workspace || cwd })
    }
    return located
  }
  if (all) {
    const items = await Session.summariesAll({ limit })
    return items.map(item => ({ id: item.id, workspace: item.workspace || cwd }))
  }
  const files = await Session.list(cwd)
  return files.slice(0, Math.max(1, limit)).map(name => ({ id: name.replace(/\.jsonl$/, ''), workspace: cwd }))
}

// 按仓库 + 时间窗（会话最早轮次日期）整桶分组，同一会话/同一时间窗绝不拆到不同 split。
// 桶数 > 1 时按 20% 取排序靠后的桶进 holdout，保证小样本也能同时产出 train/holdout。
function assignSplits(records) {
  const sessionBucket = new Map()
  for (const record of records) {
    const sessionKey = `${record.workspace}\u0000${record.sessionId}`
    const at = String(record.startedAt ?? '').slice(0, 10) || 'unknown'
    const previous = sessionBucket.get(sessionKey)
    if (!previous || at < previous.at) sessionBucket.set(sessionKey, { at, workspace: record.workspace })
  }
  const bucketBySession = new Map()
  for (const [sessionKey, info] of sessionBucket) bucketBySession.set(sessionKey, `${info.workspace}|${info.at}`)
  const buckets = [...new Set(bucketBySession.values())].sort()
  const holdout = new Set()
  if (buckets.length > 1) {
    const count = Math.max(1, Math.round(buckets.length * 0.2))
    for (const bucket of buckets.slice(-count)) holdout.add(bucket)
  }
  const recordSplit = record => {
    const bucket = bucketBySession.get(`${record.workspace}\u0000${record.sessionId}`)
    return holdout.has(bucket) ? 'holdout' : 'train'
  }
  return { buckets, holdout: [...holdout], recordSplit }
}

async function resolveArchivedResults(records, { workspace, sessionId, secrets, redactions, maxChars }) {
  const artifactsDir = sessionArtifactsDir(workspace, sessionId)
  for (const record of records) {
    for (const step of record.steps ?? []) {
      for (const call of step.toolCalls ?? []) {
        if (!call.artifactRef) continue
        const safeName = path.basename(String(call.artifactRef))
        try {
          const raw = await readFile(path.join(artifactsDir, safeName), 'utf8')
          call.resolvedResult = sanitizeDatasetText(raw, {
            secrets,
            redactions,
            maxChars: Math.max(Number(maxChars) * 10, 8000),
          })
          call.artifactResolved = true
        } catch {
          call.artifactResolved = false
          call.resolveError = '归档文件缺失或不可读'
        }
      }
    }
  }
}

async function toolCatalogHash() {
  try {
    const { toolDefinitions } = await import('./tool-registry.ts')
    if (toolDefinitions().length === 0) await import('./tools.ts')
    const defs = toolDefinitions().map(item => ({ name: item.name, description: item.description }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    return sha256(JSON.stringify(defs))
  } catch {
    return null
  }
}

async function promptVersionHash() {
  for (const rel of ['src/system-prompt.ts', 'core/prompt.ts']) {
    try {
      return sha256(await readFile(path.join(REPO_ROOT, rel), 'utf8'))
    } catch {
      // 换下一个候选文件；都没有则如实返回 null。
    }
  }
  return null
}

function repositoryCommit(cwd) {
  for (const dir of [cwd, REPO_ROOT]) {
    try {
      const out = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
      const commit = String(out).trim()
      if (commit) return commit
    } catch {
      // 非 git 工作区继续尝试源码仓库根。
    }
  }
  return null
}

async function buildManifest({ cwd, format, records, options, split }) {
  const times = records.map(record => record.startedAt).filter(Boolean).sort()
  const models = [...new Set(records.map(record => record.model).filter(Boolean))].sort()
  const sampleHash = sha256(JSON.stringify(records))
  return {
    version: 1,
    format,
    exportedAt: options.now ?? new Date().toISOString(),
    generator: { name: 'geini dataset export', packageVersion: options.packageVersion ?? null },
    commit: repositoryCommit(cwd),
    promptVersionHash: await promptVersionHash(),
    toolCatalogHash: await toolCatalogHash(),
    models,
    timeWindow: { from: times[0] ?? null, to: times[times.length - 1] ?? null },
    sampleHash,
    samples: records.length,
    split: split
      ? {
          requested: split.requested ?? null,
          buckets: split.buckets,
          holdoutBuckets: split.holdout,
          train: split.trainCount,
          holdout: split.holdoutCount,
        }
      : null,
    options: {
      resolveArtifacts: options.resolveArtifacts === true,
      maxChars: options.maxChars ?? 2000,
      sessionIds: options.sessionIds ?? null,
      all: options.all === true,
      limit: options.limit ?? 20,
    },
  }
}

// 收集轨迹记录。返回 { records, errors, summary }；单个会话读失败不拖垮整批，错误进 errors。
export async function collectTrajectoryRecords({
  cwd,
  sessionIds = null,
  all = false,
  limit = 20,
  maxChars = 2000,
  secrets = collectEnvSecretValues(process.env),
  home = homedir(),
  now = new Date().toISOString(),
  resolveArtifacts = false,
  split = null,
}: any = {}): Promise<any> {
  const resolved = path.resolve(cwd || process.cwd())
  const targets = await locateSessions({ cwd: resolved, sessionIds, all, limit })
  const records = []
  const errors = []
  const seen = new Set()
  for (const target of targets) {
    const key = `${target.id}\u0000${target.workspace}`
    if (seen.has(key)) continue
    seen.add(key)
    const workspace = target.workspace || resolved
    try {
      const { events } = await Session.load(workspace, target.id)
      const redactions = []
      if (home) redactions.push({ from: home, to: '~' })
      redactions.push({ from: workspace, to: '<workspace>' })
      if (resolved !== workspace) redactions.push({ from: resolved, to: '<workspace>' })
      const built = buildTrajectoryRecords(events, {
        sessionId: target.id,
        workspace: path.basename(workspace) || 'workspace',
        secrets,
        redactions,
        maxChars,
        now,
      })
      if (resolveArtifacts) {
        await resolveArchivedResults(built, { workspace, sessionId: target.id, secrets, redactions, maxChars })
      }
      records.push(...built)
    } catch (error) {
      errors.push(`${target.id}：${error.message}`)
    }
  }
  let splitInfo = null
  if (split !== null && split !== undefined && split !== '') {
    if (!SPLIT_VALUES.includes(split)) throw new Error(`--split 只支持 train 或 holdout，收到 "${split}"`)
    const assigned = assignSplits(records)
    const filtered = records.filter(record => assigned.recordSplit(record) === split)
    splitInfo = {
      requested: split,
      buckets: assigned.buckets,
      holdout: assigned.holdout,
      trainCount: records.filter(record => assigned.recordSplit(record) === 'train').length,
      holdoutCount: records.filter(record => assigned.recordSplit(record) === 'holdout').length,
    }
    return { records: filtered, allRecords: records, errors, summary: datasetStats(filtered), splitInfo }
  }
  return { records, allRecords: records, errors, summary: datasetStats(records), splitInfo }
}

function formatCounts(records) {
  return {
    records: records.length,
    turnCompleted: records.filter(record => record.outcome?.status === 'completed').length,
    verifiedSuccess: records.filter(record => record.outcome?.status === 'completed' && isVerifiedOutcome(record.outcome)).length,
  }
}

// 导出：按 --format 写 trajectory JSONL / shadow cases JSON / memory-eval fixture，并写 manifest 旁车文件。
export async function exportTrajectories({ cwd, out, format = 'trajectory', split = null, resolveArtifacts = false, ...rest }: any = {}): Promise<any> {
  if (!EXPORT_FORMATS.includes(format)) throw new Error(`未知导出格式 "${format}"：只支持 ${EXPORT_FORMATS.join(' / ')}`)
  const resolvedCwd = path.resolve(cwd || process.cwd())
  const collected = await collectTrajectoryRecords({
    cwd: resolvedCwd,
    split,
    resolveArtifacts,
    ...rest,
  })
  const records = collected.records
  const manifest = await buildManifest({
    cwd: resolvedCwd,
    format,
    records,
    options: { ...rest, resolveArtifacts, split, maxChars: rest.maxChars, sessionIds: rest.sessionIds, all: rest.all, limit: rest.limit },
    split: collected.splitInfo,
  })
  const defaultOut = {
    trajectory: path.join('.geini', 'datasets', 'trajectories.jsonl'),
    shadow: path.join('.geini', 'datasets', 'shadow-cases.json'),
    'memory-eval': path.join('.geini', 'datasets', 'memory-eval.json'),
  }[format]
  const resolvedOut = path.resolve(resolvedCwd, out || defaultOut)
  let content = ''
  if (format === 'trajectory') {
    content = records.length ? `${records.map(record => JSON.stringify(record)).join('\n')}\n` : ''
  } else if (format === 'shadow') {
    content = `${JSON.stringify(trajectoryToShadowCases(records), null, 2)}\n`
  } else {
    content = `${JSON.stringify(trajectoryToMemoryFixture(records, manifest, manifest.exportedAt), null, 2)}\n`
  }
  await writeFileAtomic(resolvedOut, content)
  const manifestPath = `${resolvedOut}.manifest.json`
  await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  const summary = { ...collected.summary, ...formatCounts(records) }
  return {
    out: resolvedOut,
    manifestPath,
    manifest,
    format,
    bytes: Buffer.byteLength(content, 'utf8'),
    errors: collected.errors,
    summary,
  }
}
