// 统一 eval runner：复用 phase3-ab 的隔离子进程方法（独立 GEINI_HOME/工作区），
// 同时评最终结果判分器（命令退出码 / 文件断言）与轨迹指标，并输出配对统计报告。
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computePairedEvalStats, gradeFileText, mergeVariants, normalizeSuite, renderEvalSummary } from '../core/eval-suite.ts'
import { writeFileAtomic } from './fs-atomic.ts'
import { loadModelRegistry, findModelEntry } from './model-registry.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKER_SCRIPT = path.join(REPO_ROOT, 'scripts', 'eval-worker.ts')

function sanitizeLabel(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '') || 'run'
}

export async function resolveEvalModel(name) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error('模型名不能为空')
  if (raw === 'mock' || raw === 'offline') {
    return { name: 'mock', config: { provider: 'openai', baseUrl: 'mock://', model: 'mock', apiKey: '', mock: true } }
  }
  if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || (!parsed.model && parsed.mock !== true)) throw new Error('模型 JSON 需要 model 字段或 mock:true')
    return { name: parsed.name ?? parsed.model ?? 'json-model', config: parsed }
  }
  const { models } = await loadModelRegistry()
  const entry = findModelEntry(models, raw)
  if (!entry || !entry.model) throw new Error(`模型登记表里找不到条目：${raw}（可用 mock 或模型登记名）`)
  const loopback = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(entry.baseUrl ?? ''))
  if (!entry.apiKey && !loopback) throw new Error(`模型条目 ${raw} 缺少 apiKey（非 loopback 端点拒绝无 key 调用）`)
  return {
    name: raw,
    config: {
      provider: entry.provider ?? 'openai',
      baseUrl: entry.baseUrl,
      model: entry.model,
      apiKey: entry.apiKey ?? '',
      ...(entry.pricing ? { pricing: entry.pricing } : {}),
    },
  }
}

function runChild(command, args, { cwd, env, timeoutMs, shell = false }: any = {}): Promise<any> {
  return new Promise<any>(resolve => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const child = spawn(command, args, { cwd, env, shell, stdio: ['ignore', 'pipe', 'pipe'] })
    const append = (target, chunk) => {
      const text = String(chunk ?? '')
      if (target.length < 8000) target.push(text.slice(0, 8000 - target.length))
    }
    const out = []
    const err = []
    child.stdout?.on('data', chunk => append(out, chunk))
    child.stderr?.on('data', chunk => append(err, chunk))
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { child.kill() }
    }, timeoutMs) : null
    child.on('error', error => {
      if (timer) clearTimeout(timer)
      resolve({ code: null, stdout: out.join(''), stderr: `${err.join('')}\n${error.message}`, timedOut, error: error.message })
    })
    child.on('close', code => {
      if (timer) clearTimeout(timer)
      resolve({ code, stdout: out.join(''), stderr: err.join(''), timedOut, error: null })
    })
  })
}

async function runGraders(graders, cwd): Promise<any> {
  const details = []
  for (const grader of graders) {
    if (grader.type === 'command') {
      const command = Array.isArray(grader.command) ? grader.command : [grader.command]
      const shell = typeof grader.command === 'string'
      const result = await runChild(command[0], command.slice(1), { cwd, env: process.env, timeoutMs: grader.timeoutMs, shell })
      const pass = !result.timedOut && !result.error && result.code === grader.expectExit
      details.push({
        type: 'command',
        name: command.join(' ').slice(0, 120),
        pass,
        message: pass ? '' : result.timedOut ? `超时（${grader.timeoutMs}ms）` : `退出码 ${result.code}，期望 ${grader.expectExit}${result.stderr ? `；${result.stderr.slice(-300)}` : ''}`,
        exitCode: result.code,
      })
    } else {
      const target = path.resolve(cwd, grader.path ?? '')
      if (!target.startsWith(path.resolve(cwd) + path.sep) && target !== path.resolve(cwd)) {
        details.push({ type: grader.type, name: grader.path, pass: false, message: '判分文件路径越界' })
        continue
      }
      let text = null
      try {
        text = await readFile(target, 'utf8')
      } catch {
        text = null
      }
      const graded = gradeFileText(text, grader)
      details.push({ type: grader.type, name: grader.path, pass: graded.pass, message: graded.message })
    }
  }
  return { pass: details.length ? details.every(item => item.pass) : null, details }
}

function selectScenario(variant, caseScenario) {
  return variant.scenario ?? caseScenario ?? null
}

export async function runEvalSuite({
  suite: suiteArg,
  models = ['mock'],
  reps = 1,
  outDir = null,
  cwd = process.cwd(),
  evalId = null,
  timeoutMs = 300_000,
}: any = {}) {
  if (!suiteArg) throw new Error('eval 需要 --suite <dir|suite.json>')
  const resolvedCwd = path.resolve(cwd || process.cwd())
  const suitePath = path.resolve(resolvedCwd, String(suiteArg))
  let suiteFile = suitePath
  const info = await stat(suitePath).catch(() => null)
  if (!info) throw new Error(`suite 路径不存在：${suitePath}`)
  if (info.isDirectory()) suiteFile = path.join(suitePath, 'suite.json')
  const rawSuite = JSON.parse(await readFile(suiteFile, 'utf8'))
  const suite = normalizeSuite(rawSuite, { name: path.basename(suiteFile) === 'suite.json' ? path.basename(path.dirname(suiteFile)) : path.basename(suiteFile) })
  const repCount = Number.isFinite(Number(reps)) ? Math.floor(Number(reps)) : 1
  if (repCount < 1 || repCount > 100) throw new Error(`--reps 必须是 1-100 的整数，收到 ${reps}`)
  const modelNames = (Array.isArray(models) ? models : String(models).split(','))
    .map(item => String(item ?? '').trim()).filter(Boolean)
  if (!modelNames.length) throw new Error('--models 至少给一个模型（mock 或模型登记名）')
  const resolvedModels = []
  for (const name of modelNames) resolvedModels.push(await resolveEvalModel(name))
  const generatedAt = new Date().toISOString()
  const id = evalId ? sanitizeLabel(evalId) : `${sanitizeLabel(suite.name)}-${generatedAt.replace(/[:.]/g, '-')}`
  const targetDir = outDir ? path.resolve(resolvedCwd, String(outDir)) : path.join(resolvedCwd, '.geini', 'evals', id)
  await mkdir(targetDir, { recursive: true })

  const rows = []
  const modelResults = []
  for (const model of resolvedModels) {
    const armRows = { baseline: [], candidate: [] }
    for (const testCase of suite.cases) {
      for (const arm of ['baseline', 'candidate']) {
        const suiteVariant = arm === 'baseline' ? suite.baseline : suite.candidate
        const variant = mergeVariants(suiteVariant, testCase[arm] ?? {})
        variant.config = { ...testCase.config, ...variant.config }
        for (let rep = 1; rep <= repCount; rep += 1) {
          const root = await mkdtemp(path.join(tmpdir(), 'geini-eval-'))
          const workspace = path.join(root, 'ws')
          const geiniHome = path.join(root, 'home')
          await mkdir(workspace, { recursive: true })
          await mkdir(geiniHome, { recursive: true })
          const specPath = path.join(root, 'spec.json')
          const outPath = path.join(root, 'result.json')
          const spec = {
            cwd: workspace,
            modelConfig: model.config,
            prompt: testCase.prompt,
            setup: testCase.setup,
            scenario: selectScenario(variant, testCase.scenario),
            maxRounds: testCase.maxRounds ?? undefined,
            variant: {
              promptAppend: variant.promptAppend,
              config: variant.config,
              scenario: variant.scenario,
              skill: variant.skill,
            },
          }
          await writeFile(specPath, JSON.stringify(spec), 'utf8')
          const child = await runChild(process.execPath, [WORKER_SCRIPT, '--spec', specPath, '--out', outPath], {
            cwd: REPO_ROOT,
            env: { ...process.env, GEINI_HOME: geiniHome, EVAL_GEINI_HOME: geiniHome },
            timeoutMs,
          })
          let workerResult = null
          try {
            workerResult = JSON.parse(await readFile(outPath, 'utf8'))
          } catch {
            workerResult = null
          }
          if (!workerResult || workerResult.infrastructureError || child.timedOut || child.error) {
            const error = child.timedOut ? `worker 超时（${timeoutMs}ms）` : workerResult?.error ?? child.stderr?.slice(-500) ?? child.error ?? 'worker 未产出结果'
            const row = {
              model: model.name, caseId: testCase.id, rep, arm, excluded: true, error,
              metrics: workerResult?.metrics ?? null,
              grader: { pass: false, details: [{ type: 'runner', name: 'infrastructure', pass: false, message: error }] },
            }
            armRows[arm].push(row)
            rows.push(row)
            await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
            continue
          }
          const graded: any = await runGraders(testCase.graders, workspace)
          const graderPass = graded.pass === null ? workerResult.ok === true && workerResult.status === 'completed' : graded.pass
          const row: any = {
            model: model.name,
            caseId: testCase.id,
            rep,
            arm,
            excluded: false,
            worker: {
              ok: workerResult.ok === true,
              status: workerResult.status ?? null,
              endReason: workerResult.endReason ?? null,
              gate: workerResult.gate ?? null,
              verified: workerResult.verified === true,
              durationMs: workerResult.durationMs ?? 0,
            },
            metrics: workerResult.metrics ?? null,
            grader: { pass: graderPass, details: graded.details, mode: graded.pass === null ? 'completion-fallback' : 'explicit' },
          }
          if (!testCase.graders.length) row.grader.note = 'case 未配置 grader，按回合正常完成判定'
          armRows[arm].push(row)
          rows.push(row)
          await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
        }
      }
    }
    const stats = computePairedEvalStats(armRows.baseline, armRows.candidate)
    modelResults.push({ model: model.name, stats, rows: [...armRows.baseline, ...armRows.candidate] })
  }
  const summary = {
    version: 1,
    id,
    suite: suite.name,
    suitePath: suiteFile,
    generatedAt,
    models: resolvedModels.map(item => item.name),
    caseCount: suite.cases.length,
    reps: repCount,
    results: modelResults.map(item => ({ model: item.model, stats: item.stats })),
    rows,
  }
  const report = renderEvalSummary(summary)
  const reportPath = path.join(targetDir, 'report.md')
  const summaryPath = path.join(targetDir, 'summary.json')
  await writeFileAtomic(reportPath, report)
  await writeFileAtomic(summaryPath, `${JSON.stringify(summary, null, 2)}\n`)
  return { outDir: targetDir, reportPath, summaryPath, summary, report }
}
