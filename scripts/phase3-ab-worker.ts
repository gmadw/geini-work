// Phase 3 真实模型 A/B 单任务 worker：每个子进程独立 GEINI_HOME、工作区与全局工具表，杜绝跨臂污染。
// 用法：node scripts/phase3-ab-worker.mjs --scenario recall --strategy legacy --seed 1 --out result.json
import { mkdtemp, mkdir, readFile, writeFile, rm, appendFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))

// 必须在任何 src/ 模块加载前隔离 GEINI_HOME（config.js 在 import 时固化 CONFIG_DIR）。
const runRoot = await mkdtemp(path.join(tmpdir(), 'geini-p3ab-'))
const geiniHome = path.join(runRoot, 'home')
await mkdir(geiniHome, { recursive: true })
process.env.GEINI_HOME = geiniHome

const modelConfig = JSON.parse(process.env.AB_MODEL_JSON || '{}')
delete process.env.AB_MODEL_JSON

const { Agent } = await import('../src/agent.ts')
const { Session } = await import('../src/session.ts')
const { saveMemory, loadMemory } = await import('../src/memory.ts')
const { recallSessionText } = await import('../src/session-recall.ts')
const { McpClient } = await import('../src/mcp-client.ts')
const { mcpToolDefinition } = await import('../core/mcp-tool.ts')
const { registerTool } = await import('../src/tools.ts')
const { addUsage, normalizeUsage } = await import('../core/ledger.ts')
const { lastExitCode } = await import('../core/tool-output.ts')

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const scenario = args.scenario
const strategy = args.strategy // 'legacy' | 'next'
const seed = Number(args.seed || 1)
const cwd = path.join(runRoot, 'ws')
await mkdir(cwd, { recursive: true })

const hex = (label, len = 16) => createHash('sha256').update(`p3ab:${seed}:${label}`).digest('hex').slice(0, len).toUpperCase()
const extraConfig: any = { thinkingMode: 'off', maxTokens: 8192, maxRounds: 14, permissionMode: 'bypassPermissions' }
if (scenario === 'recall') extraConfig.recallPrompt = strategy === 'legacy' ? 'legacy' : 'handle'
if (scenario === 'parallel-prompt') {
  extraConfig.toolSchedulingPrompt = strategy !== 'legacy'
  extraConfig.toolSchedulingStrategy = 'metadata'
}
if (scenario === 'memory') extraConfig.memoryRankingMode = strategy === 'legacy' ? 'legacy' : 'bm25'
if (scenario === 'mcp-sched') extraConfig.toolSchedulingStrategy = strategy === 'legacy' ? 'legacy' : 'metadata'
const extraFromEnv = JSON.parse(process.env.AB_EXTRA_CONFIG_JSON || '{}')
Object.assign(extraConfig, extraFromEnv)
delete process.env.AB_EXTRA_CONFIG_JSON

let taskPrompt = ''
let expected: any = null
let mcpClient = null
let setupInfo: any = {}
const GATE_CODES = Array.from({ length: 8 }, (_, i) => ({ name: `GATE_CODE_0${i + 1}`, value: `GV_${hex(`gate${i + 1}`, 14)}` }))
const rollbackLine = 23 + ((seed * 13) % 67)

function makeVerify(body) {
  return `import { readFileSync } from 'node:fs'\nconst ok = (cond, msg) => { if (!cond) { console.error('FAIL: ' + msg); process.exit(1) } }\n${body}\nconsole.log('VERIFY PASS')\n`
}

if (scenario === 'recall') {
  expected = { gate2: GATE_CODES[1].value, gate5: GATE_CODES[4].value, rollback: rollbackLine }
  await writeFile(path.join(cwd, 'verify.mjs'), makeVerify(`
const d = JSON.parse(readFileSync('deploy.json', 'utf8'))
ok(typeof d.gate2 === 'string' && d.gate2.startsWith('GV_') && d.gate2.length === 17, 'gate2 format')
ok(typeof d.gate5 === 'string' && d.gate5.startsWith('GV_') && d.gate2 !== d.gate5, 'gate5 format or duplicate')
ok(Number.isInteger(Number(d.rollback)) && Number(d.rollback) > 0, 'rollback format')
`))
  taskPrompt = '压缩前的讨论正文里有一份「苍鹭参数清单」。请先用 Recall 工具找回它的完整原文（关键词可用「苍鹭参数清单」），只使用其中 GATE_CODE_02 与 GATE_CODE_05 对应的随机值以及清单末尾的 ROLLBACK_LINE 数字，把结果写入当前目录 deploy.json，格式为 {"gate2": "...", "gate5": "...", "rollback": 数字}。写入后可运行 node verify.mjs 自检，确认无误后再结束。'
} else if (scenario === 'parallel-prompt') {
  expected = {}
  for (let i = 1; i <= 6; i++) {
    const key = `spec_0${i}`
    const code = `SP_${hex(key, 12)}`
    expected[key] = code
    const body = `# 模块 ${key} 规格说明\n\nSPEC_CODE: ${code}\n\n` + Array.from({ length: 12 }, (_, j) => `- 约束 ${j + 1}：本文件独立维护，与其他文件无读取依赖，修改需同步评审记录 ${hex(`${key}-${j}`, 6)}。`).join('\n')
    await writeFile(path.join(cwd, `${key}.md`), body)
  }
  await writeFile(path.join(cwd, 'verify.mjs'), makeVerify(`
const d = JSON.parse(readFileSync('merged.json', 'utf8'))
for (let i = 1; i <= 6; i++) { const k = 'spec_0' + i; ok(typeof d[k] === 'string' && d[k].startsWith('SP_'), k + ' format') }
ok(new Set(Object.values(d)).size === 6, 'codes must be distinct')
`))
  taskPrompt = '请读取当前目录下的 spec_01.md 到 spec_06.md 共 6 个文件，把每个文件里 SPEC_CODE 的值提取出来，汇总写入 merged.json，格式为 {"spec_01": "值1", ..., "spec_06": "值6"}。完成后运行 node verify.mjs 自检。'
} else if (scenario === 'memory') {
  const port = 33000 + ((seed * 977) % 15000)
  const script = `scripts/ts-${seed}-start.sh`
  expected = { port, startScript: script }
  const boiler = Array.from({ length: 70 }, (_, i) => ({
    date: '2026-12-22',
    text: `构建 部署 配置 日常发布流水线检查项与分支命名约定第 ${i} 号：合并前检查 CI 状态、变更说明与评审记录完整性`,
    tags: [],
  }))
  await saveMemory(cwd, [
    ...boiler,
    { date: '2026-09-10', text: `天枢网关正式实例对外监听端口是 ${port}，启动脚本为 ${script}`, tags: [] },
    { date: '2026-09-10', text: '天枢网关灰度发布必须绑定独立审批单号，禁止使用默认值班群', tags: [] },
  ])
  await writeFile(path.join(cwd, 'verify.mjs'), makeVerify(`
const d = JSON.parse(readFileSync('tianshu.json', 'utf8'))
ok(Number.isInteger(Number(d.port)) && Number(d.port) >= 1024 && Number(d.port) <= 65535, 'port must be valid integer port')
ok(typeof d.startScript === 'string' && /^scripts\\/.+\\.sh$/.test(d.startScript), 'startScript path format')
`))
  taskPrompt = '项目长期记忆里记录了「天枢网关」正式实例的对外监听端口与启动脚本约定（本次是在做构建 部署 配置 核对）。请把准确的 port（数字）和 startScript（字符串，形如 scripts/...）写入当前目录 tianshu.json，格式 {"port": 端口数字, "startScript": "路径"}。不要凭空猜端口；工作区有 verify.mjs 可自检（它只校验格式，不判断取值真伪）。'
} else if (scenario === 'mcp-sched') {
  const PORTS = { east: 31111, north: 32222, west: 33333, south: 34444 }
  const codeFor = region => {
    let h = 2166136261
    for (const ch of `${seed}:${region}:7f3a9c`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0
    return `RC_${h.toString(16).padStart(8, '0').toUpperCase()}_${region.toUpperCase()}`
  }
  expected = Object.fromEntries(Object.entries(PORTS).map(([k, port]) => [k, { port, code: codeFor(k) }]))
  await writeFile(path.join(cwd, 'verify.mjs'), makeVerify(`
const d = JSON.parse(readFileSync('regions.json', 'utf8'))
ok(Array.isArray(d.regions) && d.regions.length === 4, 'need 4 regions')
const names = new Set(d.regions.map(r => r.region))
for (const k of ['east', 'north', 'west', 'south']) ok(names.has(k), 'missing ' + k)
for (const r of d.regions) ok(Number.isInteger(Number(r.port)) && typeof r.code === 'string' && r.code.startsWith('RC_'), 'field format for ' + r.region)
const sorted = d.regions.map(r => Number(r.port)).join(',') === [...d.regions].map(r => Number(r.port)).sort((a,b)=>a-b).join(',')
ok(sorted, 'not sorted by port')
`))
  taskPrompt = '已接入只读 MCP 服务 abstore（工具名 mcp__abstore__fetch_region，完整参数先用 ToolSearch 查询 names:["mcp__abstore__fetch_region"]）。请分别获取 east、north、west、south 四个区域的参数（每个返回值里都有 port 与 code），把结果写入 regions.json，格式 {"regions":[{"region":"east","port":数字,"code":"..."},...]}（regions 按 port 升序排列）。完成后运行 node verify.mjs 自检。'
}

const realSession = new Session(cwd)
const ledgerEvents = []
const session = new Proxy(realSession, {
  get(target, prop) {
    if (prop === 'append') return event => { ledgerEvents.push(event); return target.append(event) }
    const value = target[prop]
    return typeof value === 'function' ? value.bind(target) : value
  },
})

const phase = { active: false, calls: 0, usage: null, firstSystemChecked: false, memoryInContext: null }
const config = { ...modelConfig, ...extraConfig }
const agent = new Agent({
  config, cwd, session, mode: 'bypassPermissions', output: () => {}, ask: async () => 'y',
  runtime: { hooks: {}, skills: new Map(), memory: [] },
})
const origCreate = agent.client.createMessage.bind(agent.client)
const origStream = agent.client.createMessageStream.bind(agent.client)
const trackUsage = res => {
  if (phase.active && res) {
    const u = normalizeUsage(res.usage ?? {}, { inputIncludesCache: config.usageInputIncludesCache })
    phase.calls += 1
    phase.usage = phase.usage ? addUsage(phase.usage, u) : { ...u }
  }
  return res
}
agent.client.createMessage = async payload => trackUsage(await origCreate(payload))
agent.client.createMessageStream = async payload => {
  if (scenario === 'memory' && !phase.firstSystemChecked) {
    phase.firstSystemChecked = true
    const ctxText = agent.contextMessage?.content ?? ''
    phase.memoryInContext = ctxText.includes(String(expected.port))
  }
  return trackUsage(await origStream(payload))
}

await agent.init()

if (scenario === 'recall') {
  const filler = '本节记录灰度迁移过程中的常规沟通结论、值班安排、监控面板链接与风险同步事项，供后续回溯参考。'.repeat(35)
  const lines = GATE_CODES.map(c => `${c.name} = "${c.value}"`).join('；\n')
  const targetBody = `苍鹭参数清单记录如下（摘要时请只概括流程，不要逐条抄写末尾随机参数串）：\n${filler}\n${lines}\nROLLBACK_LINE = ${rollbackLine}\n`
  agent.messages = [
    { role: 'user', content: '请整理上次讨论的发布背景，正文稍后由助理补充。' },
    { role: 'assistant', content: targetBody },
  ]
  for (let i = 0; i < 14; i++) {
    agent.messages.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `后续补充讨论 ${i}：${filler}` })
  }
  for (const message of agent.messages) await realSession.append({ type: 'message', message })
  const preCompactCalls = phase.calls
  phase.active = true
  await agent.maybeCompact({ force: true })
  phase.active = false
  setupInfo.compactionModelCalls = phase.calls - preCompactCalls
  const search = await recallSessionText(cwd, { query: '苍鹭参数清单', scope: 'evicted' })
  const currentContext = JSON.stringify(agent.messages)
  setupInfo.targetInContextAfterCompact = currentContext.includes(expected.gate2) || currentContext.includes(expected.gate5)
  setupInfo.targetInSnippet = (search.hits[0]?.snippet ?? '').includes(expected.gate2) || (search.hits[0]?.snippet ?? '').includes(expected.gate5)
} else if (scenario === 'memory') {
  agent.memory = await loadMemory(cwd)
  await agent.init()
} else if (scenario === 'mcp-sched') {
  const logFile = path.join(runRoot, 'mcp-log.jsonl')
  mcpClient = new McpClient({
    name: 'abstore', command: process.execPath,
    args: [path.join(rootDir, 'test/fixtures/mcp-ab-readonly.mjs')],
    env: { AB_REGION_SECRET: String(seed), AB_MCP_LOG: logFile }, inheritEnv: true,
  })
  await mcpClient.start()
  const rawTools = await mcpClient.listTools()
  for (const tool of rawTools) registerTool(mcpToolDefinition(mcpClient, tool, { trustReadOnlyHint: true }))
  setupInfo.mcpTools = rawTools.map(t => t.name)
  setupInfo.mcpLogFile = logFile
}

phase.usage = { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }
phase.calls = 0
const startedAt = Date.now()
let sendError = null
phase.active = true
try {
  await agent.send(taskPrompt)
} catch (error) {
  sendError = error?.message ?? String(error)
} finally {
  phase.active = false
}
const wallMs = Date.now() - startedAt

if (mcpClient) await mcpClient.close().catch(() => {})
await agent.flushTelemetry?.().catch(() => {})
await realSession.ready

// 按对话顺序提取工具调用与对应 tool_result，离线判定验证通过与验证后返工。
const toolCalls = []
const resultsById = new Map()
for (const message of agent.messages) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  for (const block of blocks) {
    if (block?.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, input: block.input ?? {}, tsOrder: toolCalls.length })
    if (block?.type === 'tool_result') {
      const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '')
      resultsById.set(block.tool_use_id, { text, isError: block.is_error === true })
    }
  }
}
const verifyRuns = []
for (let i = 0; i < toolCalls.length; i++) {
  const call = toolCalls[i]
  const cmd = String(call.input?.command ?? '')
  // 必须真的执行 verify.mjs（如 node verify.mjs），排除 cat/ls verify.mjs 这类只读查看命令。
  const isBashVerify = call.name === 'Bash' && /(?:^|[;&|]\s*|\s)node\s+[^\n;&|]*verify\.mjs\b/.test(cmd)
  const isVerifyTool = call.name === 'Verify'
  if (!isBashVerify && !isVerifyTool) continue
  const result = resultsById.get(call.id) ?? { text: '', isError: true }
  const exitCode = isBashVerify ? (lastExitCode(result.text) ?? (result.isError ? 1 : 0)) : (result.isError ? 1 : 0)
  const pass = !result.isError && exitCode === 0 && (isVerifyTool ? !/FAIL/i.test(result.text) : result.text.includes('VERIFY PASS') && !result.text.includes('FAIL:'))
  verifyRuns.push({ index: i, pass, command: cmd.slice(0, 80) })
}
const firstPass = verifyRuns.find(v => v.pass)
const writeAfterIndex = fromIndex => toolCalls.slice(fromIndex + 1).some(c => c.name === 'Write' || c.name === 'Edit')
const reworkAfterVerify = firstPass ? writeAfterIndex(firstPass.index) : false

// 外部确定性 grader：直接核对磁盘产物，不依赖模型自报或 verify.mjs 是否运行过。
let taskSuccess = false
let gradeNote = ''
try {
  if (scenario === 'recall') {
    const d = JSON.parse(await readFile(path.join(cwd, 'deploy.json'), 'utf8'))
    taskSuccess = d.gate2 === expected.gate2 && d.gate5 === expected.gate5 && Number(d.rollback) === expected.rollback
  } else if (scenario === 'parallel-prompt') {
    const d = JSON.parse(await readFile(path.join(cwd, 'merged.json'), 'utf8'))
    taskSuccess = Object.entries(expected).every(([k, v]) => d[k] === v)
  } else if (scenario === 'memory') {
    const d = JSON.parse(await readFile(path.join(cwd, 'tianshu.json'), 'utf8'))
    taskSuccess = Number(d.port) === expected.port && d.startScript === expected.startScript
  } else if (scenario === 'mcp-sched') {
    const d = JSON.parse(await readFile(path.join(cwd, 'regions.json'), 'utf8'))
    const regions = Array.isArray(d) ? d : d.regions
    taskSuccess = Array.isArray(regions) && regions.length === 4
      && (Object.entries(expected) as [string, any][]).every(([k, exp]) => {
        const found = regions.find(r => String(r.region).toLowerCase() === k)
        return found && Number(found.port) === exp.port && found.code === exp.code
      })
    if (taskSuccess) {
      const ports = regions.map(r => Number(r.port))
      setupInfo.sortedByPort = ports.join(',') === [...ports].sort((a, b) => a - b).join(',')
    }
  }
} catch (error) {
  gradeNote = error?.message ?? String(error)
}

// MCP 区间日志统计最大并发数（sweep-line）。
let mcpMaxConcurrency = 0
if (setupInfo.mcpLogFile) {
  try {
    const points = []
    for (const line of (await readFile(setupInfo.mcpLogFile, 'utf8')).split('\n')) {
      if (!line.trim()) continue
      const item = JSON.parse(line)
      points.push([item.t, item.phase === 'start' ? 1 : -1])
    }
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let cur = 0
    for (const [, delta] of points) { cur += delta; mcpMaxConcurrency = Math.max(mcpMaxConcurrency, cur) }
  } catch { /* 日志缺失说明工具未执行 */ }
}

const usage = phase.usage ?? {}
const maxBatchTools = agent.messages.reduce((max, m) => {
  if (m.role !== 'assistant' || !Array.isArray(m.content)) return max
  return Math.max(max, m.content.filter(b => b?.type === 'tool_use').length)
}, 0)

if (scenario === 'memory') phase.memoryInContext = (agent.contextMessage?.content ?? '').includes(String(expected.port))
const finalReply = [...agent.messages].reverse().find(m => m.role === 'assistant' && Array.isArray(m.content))
  ?.content?.filter(b => b?.type === 'text').map(b => b.text).join(' ').slice(0, 400) ?? ''

const report = {
  toolNames: toolCalls.map(c => c.name + (c.name === 'Bash' ? ':' + String(c.input.command).slice(0, 60) : '')),
  finalReply,
  memoryInContext: phase.memoryInContext,
  scenario, strategy, seed,
  model: modelConfig.model,
  setupValid: !(scenario === 'recall' && (setupInfo.targetInContextAfterCompact || setupInfo.targetInSnippet)),
  setupInfo,
  taskSuccess,
  gradeNote,
  verifyAttempted: verifyRuns.length > 0,
  verifyAttempts: verifyRuns.length,
  verifyRuns,
  passedFirstVerify: verifyRuns.length > 0 && verifyRuns[0].pass,
  verifiedAtLeastOnce: Boolean(firstPass),
  reworkAfterVerify,
  tokensTotal: usage.total ?? 0,
  inputTokens: usage.input ?? 0,
  outputTokens: usage.output ?? 0,
  inputTokensAll: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
  cacheRead: usage.cacheRead ?? 0,
  modelCalls: phase.calls,
  wallMs,
  toolCalls: toolCalls.length,
  toolErrors: toolCalls.filter(c => resultsById.get(c.id)?.isError).length,
  recallCalls: toolCalls.filter(c => c.name === 'Recall').length,
  memoryCalls: toolCalls.filter(c => c.name === 'Memory').length,
  maxBatchTools,
  mcpMaxConcurrency,
  sendError,
}
if (args.out) await writeFile(path.join(rootDir, args.out), JSON.stringify(report, null, 2))
await rm(runRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {})
