// `geini eval run` 单次隔离 worker：独立 GEINI_HOME、独立工作区、独立工具表，避免 baseline/candidate 互相污染。
// 用法：node scripts/eval-worker.ts --spec <spec.json> --out <result.json>
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))

// 必须在任何 src/ 模块加载前隔离 GEINI_HOME（config.ts 在 import 时固化 CONFIG_DIR）。
if (process.env.EVAL_GEINI_HOME) process.env.GEINI_HOME = process.env.EVAL_GEINI_HOME
const spec = JSON.parse(await readFile(args.spec, 'utf8'))
const cwd = path.resolve(spec.cwd)
await mkdir(cwd, { recursive: true })
for (const [file, content] of Object.entries(spec.setup ?? {})) {
  const target = path.resolve(cwd, file)
  if (!target.startsWith(path.resolve(cwd) + path.sep)) throw new Error(`setup 路径越界：${file}`)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, String(content ?? ''), 'utf8')
}
const variant = spec.variant ?? {}
if (variant.skill?.name) {
  const skillDir = path.join(cwd, 'skills', variant.skill.name)
  await mkdir(skillDir, { recursive: true })
  await writeFile(path.join(skillDir, 'SKILL.md'), String(variant.skill.content ?? ''), 'utf8')
}

const { Agent } = await import('../src/agent.ts')
const { Session } = await import('../src/session.ts')
const { loadSkills } = await import('../src/skills.ts')
const { computeEvalTrajectoryMetrics } = await import('../core/eval-suite.ts')

const ledgerEvents = []
const realSession = new Session(cwd)
const session = new Proxy(realSession, {
  get(target, prop) {
    if (prop === 'append') return event => { ledgerEvents.push(event); return target.append(event) }
    const value = target[prop]
    return typeof value === 'function' ? value.bind(target) : value
  },
})

const isMock = spec.modelConfig?.mock === true || spec.modelConfig?.baseUrl === 'mock://' || spec.modelConfig?.model === 'mock'
const config = {
  ...spec.modelConfig,
  ...(isMock ? { mock: true, provider: spec.modelConfig?.provider ?? 'openai', baseUrl: spec.modelConfig?.baseUrl ?? 'mock://', model: spec.modelConfig?.model ?? 'mock' } : {}),
  permissionMode: 'bypassPermissions',
  ...(spec.maxRounds ? { maxRounds: spec.maxRounds } : {}),
  ...(variant.config ?? {}),
}
if (isMock) config.mock = true

const startedAt = Date.now()
let result
try {
  const skills = await loadSkills({ cwd })
  const agent = new Agent({
    config,
    cwd,
    session,
    mode: 'bypassPermissions',
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'y',
    runtime: { hooks: {}, skills, memory: [] },
  })
  await agent.init()
  if (isMock) agent.client.setScenario?.(variant.scenario ?? spec.scenario ?? [])
  if (variant.promptAppend) {
    agent.promptOverrides = {
      extraBlocks: [...(agent.promptOverrides?.extraBlocks ?? []), { name: 'Eval variant', content: String(variant.promptAppend) }],
    }
    await agent.syncSystem(true)
  }
  await agent.send(spec.prompt)
  const text = [...(agent.messages ?? [])].reverse().find(message => message?.role === 'assistant')?.content
  const textOut = typeof text === 'string' ? text : Array.isArray(text) ? text.filter(b => b?.type === 'text').map(b => b.text).join('\n') : ''
  const durationMs = Date.now() - startedAt
  const verified = agent.lastTurn?.gate === 'verified' || agent.lastTurn?.gate?.verified === true
  const metrics = computeEvalTrajectoryMetrics(ledgerEvents, {
    rounds: agent.lastTurn?.rounds,
    tokens: agent.turnUsage?.total,
    cost: agent.turnCost,
    durationMs,
    verified,
  })
  result = {
    ok: true,
    text: textOut,
    status: agent.lastTurn?.status ?? null,
    endReason: agent.lastTurn?.endReason ?? null,
    gate: agent.lastTurn?.gate ?? null,
    verified,
    usage: agent.turnUsage ?? null,
    cost: agent.turnCost ?? null,
    durationMs,
    metrics,
  }
} catch (error) {
  result = {
    ok: false,
    infrastructureError: true,
    error: error?.message ?? String(error),
    durationMs: Date.now() - startedAt,
    metrics: computeEvalTrajectoryMetrics(ledgerEvents),
  }
}
await writeFile(args.out, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
process.exit(0)
