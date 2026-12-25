
// 提示词影子评测：同一批 case 用"当前提示"与"候选提示"各跑一遍，比较可观察的行为差异。
// 用法：
//   node scripts/prompt-shadow.mjs [--cases test/shadow/cases.json] [--out docs/shadow.md] [--json]
// case 里的 router / worker 都是 mock 场景：router 走当前进程的 client.setScenario，
// worker 走 GEINI_MOCK_SCRIPT（派发时才创建执行 Agent）。所有运行都在临时目录里，不碰真实会话。

import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Agent } from '../src/agent.js'
import { enterAssistant, runAssistantTurn, uninstallAssistantTools } from '../src/assistant.js'
import { unverifiedIds } from '../core/assistant/loop.ts'
import { gradeOutcome, renderShadowReport } from '../core/shadow.ts'

function parseArgs(argv) {
  const opts = { cases: 'test/shadow/cases.json', out: '', json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--json') opts.json = true
    else if (value === '--out') opts.out = argv[++index] ?? ''
    else if (value === '--cases') opts.cases = argv[++index] ?? opts.cases
  }
  return opts
}

async function runOnce(testCase, extraRule) {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-shadow-'))
  const printed = []
  const previous = process.env.GEINI_MOCK_SCRIPT
  const workerFile = path.join(dir, 'worker-scenario.json')
  await writeFile(workerFile, JSON.stringify(testCase.worker ?? []))
  process.env.GEINI_MOCK_SCRIPT = workerFile
  try {
    const agent = new Agent({
      config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions' },
      cwd: dir,
      session: null,
      mode: 'bypassPermissions',
      output: text => printed.push(text),
      rawOutput: text => printed.push(text),
      ask: async () => 'y',
      runtime: { hooks: {}, skills: new Map() },
    })
    await agent.init()
    agent.client.setScenario(testCase.router ?? [])
    const state = await enterAssistant(agent)
    if (extraRule) {
      agent.promptOverrides = {
        extraBlocks: [...(agent.promptOverrides?.extraBlocks ?? []), { name: 'Shadow variant', content: extraRule }],
      }
      await agent.syncSystem(true)
    }
    await runAssistantTurn(agent, testCase.prompt ?? '看看现在有什么可做的')
    const cycle = state.cycle
    return {
      dispatched: cycle?.dispatched ?? 0,
      failed: (cycle?.history ?? []).reduce((total, round) => total + (round.failed ?? 0), 0),
      unverified: cycle ? unverifiedIds(cycle).length : 0,
      toolRounds: Number(agent.lastTurn?.rounds ?? 0),
      cycles: cycle?.history?.length ?? 0,
      // 变体提示有没有真的进系统提示，用它自证：只改报告不改提示的"影子"没有意义。
      systemChars: agent.system.length,
      output: printed.join(''),
    }
  } finally {
    if (previous === undefined) delete process.env.GEINI_MOCK_SCRIPT
    else process.env.GEINI_MOCK_SCRIPT = previous
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const cases = JSON.parse(await readFile(opts.cases, 'utf8'))
  const rows = []
  for (const testCase of cases) {
    const baseline = await runOnce(testCase, '')
    const variant = await runOnce(testCase, testCase.variant ?? '')
    rows.push({
      name: testCase.name ?? testCase.prompt ?? '(unnamed)',
      baseline: { outcome: baseline, grade: gradeOutcome(baseline, testCase.expect ?? {}) },
      variant: {
        outcome: variant,
        grade: gradeOutcome(variant, { ...(testCase.expect ?? {}), ...(testCase.variantExpect ?? {}) }),
      },
    })
  }
  const report = renderShadowReport(rows)
  if (opts.out) {
    await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true })
    await writeFile(opts.out, report, 'utf8')
  }
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ rows }, null, 2)}\n`)
    return
  }
  process.stdout.write(report)
}

try {
  await main()
} finally {
  uninstallAssistantTools()
}
