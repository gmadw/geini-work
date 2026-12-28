// AI生成
// Phase 3 真实模型 A/B 调度与报告：配对派发子进程 worker，聚合 tokens/task、验证后返工率与任务成功率。
// 用法：node scripts/phase3-ab.mjs [--model deepseek-flash-hr] [--reps 6] [--concurrency 2] [--only recall,memory] [--tag run1]
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
process.chdir(rootDir)
const { loadModelRegistry, findModelEntry } = await import('../src/model-registry.ts')
const { LEVER_DEFINITIONS, buildLeverJobs, parseLeverSelection, resolveLeverConfig } = await import('../core/levers.ts')

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))

const modelName = args.model || 'deepseek-flash-hr'
const reps = Number(args.reps || 6)
const concurrency = Number(args.concurrency || 2)
const tag = String(args.tag || 'main').replace(/[^A-Za-z0-9._-]/g, '_')
const allScenarios = ['recall', 'parallel-prompt', 'memory', 'mcp-sched']
const scenarios = args.only ? String(args.only).split(',') : allScenarios
const leverIds = args.levers ? parseLeverSelection(args.levers) : []
if (args['list-levers']) {
  console.log(LEVER_DEFINITIONS.map(lever => `${lever.id}\t${lever.driver}\t${lever.label}`).join('\n'))
  process.exit(0)
}
const outDir = path.join(rootDir, '.tmp', 'phase3-ab', `${tag}-${modelName.replace(/[^A-Za-z0-9._-]/g, '_')}`)
await mkdir(outDir, { recursive: true })

const jobs = []
for (const scenario of scenarios) {
  for (let seed = 1; seed <= reps; seed++) {
    const strategies = seed % 2 === 0 ? ['legacy', 'next'] : ['next', 'legacy']
    for (const strategy of strategies) jobs.push({ scenario, strategy, seed })
  }
}
jobs.push(...buildLeverJobs(leverIds, reps))
if (args['dry-run']) {
  console.log(JSON.stringify({ model: modelName, reps, jobs: jobs.map(job => ({ ...job, ...requireLeverConfig(job) })) }, null, 2))
  process.exit(0)
}
function requireLeverConfig(job) {
  return job.lever ? resolveLeverConfig(job.lever, job.strategy) : {}
}

const { models } = await loadModelRegistry()
const entry = findModelEntry(models, modelName)
if (!entry?.apiKey) throw new Error(`模型登记表里找不到可用密钥的模型：${modelName}`)
const overrideKey = args.useEnvKey === 'anthropic' ? process.env.ANTHROPIC_AUTH_TOKEN : null
if (args.useEnvKey === 'anthropic' && !overrideKey) throw new Error('环境变量 ANTHROPIC_AUTH_TOKEN 未设置')
const modelJson = JSON.stringify({
  provider: entry.provider,
  baseUrl: overrideKey && process.env.ANTHROPIC_BASE_URL ? process.env.ANTHROPIC_BASE_URL : entry.baseUrl,
  model: entry.model,
  apiKey: overrideKey || entry.apiKey,
})

function runWorker(job) {
  const baseName = `${job.scenario}-${job.strategy}-s${job.seed}`.replace(/[^A-Za-z0-9._-]/g, '_')
  const outFile = path.join(outDir, `${baseName}.json`)
  const attemptOnce = attempt => new Promise<any>((resolve, reject) => {
    const child = spawn(process.execPath, [
      path.join(rootDir, job.lever ? 'scripts/phase3-lever-worker.ts' : 'scripts/phase3-ab-worker.ts'),
      '--scenario', job.scenario, '--strategy', job.strategy, '--seed', String(job.seed), '--out', path.relative(rootDir, outFile),
      ...(job.lever ? ['--lever', job.lever] : []),
    ], {
      cwd: rootDir,
      env: { ...process.env, AB_MODEL_JSON: modelJson },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4000) })
    child.stdout.on('data', () => {})
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* 超时回收子进程 */ }
      reject(new Error(`worker 超时（${Math.round(jobTimeoutMs / 1000)}s）`))
    }, jobTimeoutMs)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', async code => {
      clearTimeout(timer)
      try {
        const raw = JSON.parse(await readFile(outFile, 'utf8'))
        if (code !== 0) return reject(new Error(`worker exit ${code}: ${stderr.slice(-300)}`))
        return resolve({ ...raw, infraRetries: attempt })
      } catch (error) {
        return reject(new Error(`worker 结果不可读（exit ${code}）：${error.message} ${stderr.slice(-300)}`))
      }
    })
  })
  const jobTimeoutMs = 300_000
  return attemptOnce(0).catch(error => {
    console.warn(`[retry] ${baseName} 首次运行异常：${error.message}，重试一次（仅基础设施异常）`)
    return attemptOnce(1)
  })
}

const results = []
let cursor = 0
const workerCount = Math.min(concurrency, jobs.length)
async function runPool() {
  while (cursor < jobs.length) {
    const job = jobs[cursor]
    cursor += 1
    const label = `[${results.length + 1}/${jobs.length}] ${job.scenario}/${job.strategy}/seed=${job.seed}`
    try {
      const report = await runWorker(job)
      results.push(report)
      console.log(`${label} -> success=${report.taskSuccess} tokens=${report.tokensTotal} calls=${report.modelCalls} verifyPass=${report.passedFirstVerify} rework=${report.reworkAfterVerify} ms=${report.wallMs} ${report.sendError ? 'ERR=' + report.sendError.slice(0, 80) : ''}`)
    } catch (error) {
      console.error(`${label} -> FAILED: ${error.message}`)
      results.push({ ...job, infraFailed: true, error: error.message })
    }
    await writeFile(path.join(outDir, 'partial-results.json'), JSON.stringify(results, null, 2))
  }
}

const startedAt = Date.now()
await Promise.all(Array.from({ length: workerCount }, () => runPool()))
await writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))

const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0)
const median = list => {
  if (!list.length) return 0
  const sorted = [...list].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const pct = (num, den) => (den > 0 ? `${((num / den) * 100).toFixed(1)}%` : 'n/a')

const scenarioNames = {
  recall: '提示词维度：Recall 句柄两步检索提示 vs 关键词回取提示',
  'parallel-prompt': '提示词维度：只读工具并行提示 开 vs 关',
  memory: '记忆排序维度：CJK 分词 + IDF 加权 vs legacy 词重叠',
  'mcp-sched': '工具调度维度：readOnlyHint MCP 并行 + 并行提示 vs legacy 静态名单',
}

const summary = {}
for (const scenario of scenarios) {
  summary[scenario] = {}
  for (const strategy of ['legacy', 'next']) {
    const allArmRuns = results.filter(r => !r.infraFailed && r.scenario === scenario && r.strategy === strategy)
    const apiErrorRuns = allArmRuns.filter(r => r.sendError)
    const runs = allArmRuns.filter(r => !r.sendError)
    const validRuns = runs.filter(r => r.setupValid !== false)
    const pool = validRuns.length ? validRuns : runs
    const n = pool.length
    const verified = pool.filter(r => r.verifiedAtLeastOnce).length
    const reworks = pool.filter(r => r.reworkAfterVerify).length
    const successes = pool.filter(r => r.taskSuccess).length
    summary[scenario][strategy] = {
      n, excludedInvalidSetup: runs.length - n, excludedApiError: apiErrorRuns.length,
      tokensMean: Math.round(mean(pool.map(r => r.tokensTotal || 0))),
      tokensMedian: Math.round(median(pool.map(r => r.tokensTotal || 0))),
      inputTokensMean: Math.round(mean(pool.map(r => r.inputTokens || 0))),
      outputTokensMean: Math.round(mean(pool.map(r => r.outputTokens || 0))),
      inputAllMean: Math.round(mean(pool.map(r => r.inputTokensAll || 0))),
      modelCallsMean: Number(mean(pool.map(r => r.modelCalls || 0)).toFixed(2)),
      roleModelCallsMean: Number(mean(pool.map(r => r.roleModelCalls || 0)).toFixed(2)),
      wallMsMean: Math.round(mean(pool.map(r => r.wallMs || 0))),
      taskSuccessRate: pct(successes, n),
      taskSuccessCount: `${successes}/${n}`,
      reworkAfterVerifyRate: verified > 0 ? pct(reworks, verified) : 'n/a (0 次验证通过)',
      reworkRaw: `${reworks}/${verified}`,
      reworkAllRunsRate: pct(reworks, n),
      passedFirstVerifyRate: pct(pool.filter(r => r.passedFirstVerify).length, n),
      verifyAttemptRate: pct(pool.filter(r => r.verifyAttempted).length, n),
      toolErrorsMean: Number(mean(pool.map(r => r.toolErrors || 0)).toFixed(2)),
      recallCallsMean: Number(mean(pool.map(r => r.recallCalls || 0)).toFixed(2)),
      memoryCallsMean: Number(mean(pool.map(r => r.memoryCalls || 0)).toFixed(2)),
      memoryTargetInContextRate: scenario === 'memory' ? pct(pool.filter(r => r.memoryInContext === true).length, n) : 'n/a',
      maxBatchToolsMean: Number(mean(pool.map(r => r.maxBatchTools || 0)).toFixed(2)),
      mcpMaxConcurrencyMean: Number(mean(pool.map(r => r.mcpMaxConcurrency || 0)).toFixed(2)),
      sendErrors: pool.filter(r => r.sendError).length,
    }
  }
}

await writeFile(path.join(outDir, 'summary.json'), JSON.stringify({ model: entry.model, modelEntry: entry.name, tag, reps, levers: leverIds, durationMin: Number(((Date.now() - startedAt) / 60000).toFixed(2)), summary, results }, null, 2))
console.log(`\nSummary written to ${path.join(outDir, 'summary.json')} (${((Date.now() - startedAt) / 60000).toFixed(1)} min)`)
console.log(JSON.stringify(summary, null, 2))
