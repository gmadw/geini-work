// `geini eval run` 子命令：显式真实模型/离线 mock 配对评测，报告写工作区 .geini/evals/<id>/ 或 --out，不覆盖 docs/。
import path from 'node:path'
import { runEvalSuite } from './eval-runner.ts'

export async function runEvalCommand(opts) {
  const action = opts._[1] ?? 'run'
  if (action !== 'run') throw new Error(`未知 eval 子命令 "${action}"：目前只支持 run`)
  const cwd = opts.cwd ? path.resolve(String(opts.cwd)) : process.cwd()
  const suite = opts.suite ?? opts._[2]
  if (!suite) throw new Error('eval run 需要 --suite <dir|suite.json>')
  const models = opts.models ? String(opts.models).split(',').map(item => item.trim()).filter(Boolean) : ['mock']
  const reps = opts.reps === undefined ? 1 : Number(opts.reps)
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 300_000
  const result = await runEvalSuite({
    suite,
    models,
    reps,
    outDir: opts.out ? String(opts.out) : null,
    cwd,
    evalId: opts.evalId ? String(opts.evalId) : null,
    timeoutMs,
  })
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({
      outDir: result.outDir,
      reportPath: result.reportPath,
      summaryPath: result.summaryPath,
      suite: result.summary.suite,
      models: result.summary.models,
      caseCount: result.summary.caseCount,
      reps: result.summary.reps,
      results: result.summary.results,
    }, null, 2)}\n`)
  } else {
    process.stdout.write(result.report)
    process.stdout.write(`报告目录：${result.outDir}\n`)
  }
  return 0
}
