// AI生成
// Phase 3 A/B 调度父进程（classic 场景 + 12 个设计杠杆）。
// 诚实性契约：
// - worker 非零退出、超时、结果 JSON 不可读、sendError 非空、setupValid=false 都不算有效样本；
//   基础设施失败重试一次后仍失败则记为 infraFailed=true 并写入 results.json / infra-failures.json，绝不混入成功率或 token 均值池；
// - setupValid=false（如 recall 前置条件不满足）同样从有效统计池剔除，且绝不“池空了就退回把无效样本算进去”；
// - 存在任何 infraFailure、或任一待评估场景有效配对为 0 时：summary.json 的 ok=false、终端打印明确报错横幅、进程以非零码退出；
// - 自动调用 phase3-ab-report.ts 把报告写到结果目录 report.md（不覆盖受版本控制的 docs/phase3-ab.md）。
// 用法见 --help。支持离线本地回环模式（不传 --model 与 AB_MODEL_JSON 时自动启用，worker 内起 127.0.0.1 模型服务，零外网/API 费用）。
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
process.chdir(rootDir)

const args: Record<string, any> = Object.fromEntries(process.argv.slice(2).reduce((acc: any[], cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))

const { LEVER_DEFINITIONS, SELF_CORRECTION_LEVER, SELF_CORRECTION_STRATEGIES, buildLeverJobs, leverById, parseLeverSelection, resolveLeverConfig } = await import('../core/levers.ts')
const { mcnemarPaired, relativeDiffPct, holmAdjust, wilsonInterval } = await import('../core/ab-stats.ts')
const { canonicalStrategies, isTwoArmLegacyNext, pairSpecsFor, computePairStats, armExtraMetrics, signTestP } = await import('./phase3-ab-pairwise.ts')

const HELP = `Phase 3 配对 A/B 评测（classic 4 场景 + 12 个设计杠杆）

用法：
  node scripts/phase3-ab.ts [选项]

模式与场景选择：
  --offline                     强制使用本地回环可控模型（worker 内监听 127.0.0.1 的 OpenAI 兼容服务，跑真实非 mock HTTP/SSE/工具/git worktree 循环，零外网零 API 费用）
                                未传 --model 与 AB_MODEL_JSON 时默认即离线模式；离线默认只跑 12 个杠杆（classic 4 场景依赖真实模型摘要质量）。
  --model <name>                使用模型登记表（~/.geini/models.json）里的条目名；显式指定时若找不到条目或外部地址缺 apiKey 会直接报错
  AB_MODEL_JSON                 环境变量 JSON（{provider, baseUrl, model, apiKey, mock}）优先于登记表；mock:true / baseUrl:'mock://' 触发 worker 内嵌本地回环服务；
                                传真实但不可达地址（如 http://127.0.0.1:1/v1, mock:false）可实测基础设施失败暴露链路
  --role-model <name>           从模型登记表给 summarizer 与 verifier 角色统一指定条目（支持不同 provider/baseUrl/model/apiKey）
  --summarizer-model <name>     单独给摘要角色指定模型登记表条目（写入 AB_SUMMARIZER_MODEL_JSON 传给 worker）
  --verifier-model <name>       单独给验证/critic 角色指定模型登记表条目（写入 AB_VERIFIER_MODEL_JSON 传给 worker）
                                也可直接用环境变量 AB_SUMMARIZER_MODEL_JSON / AB_VERIFIER_MODEL_JSON（JSON 对象含 model/baseUrl/apiKey/provider）

  --only <a,b>                  只跑指定 classic 场景（recall, parallel-prompt, memory, mcp-sched），不带 --levers 时不跑杠杆（兼容旧用法）
  --levers <id1,id2|all>        指定要跑的杠杆子集（默认不带 --only/--levers/--only-levers 时全部 12 个；self-correction 需显式指定，不混入 all）
  --self-correction             只跑综述 3.5 三臂自纠错对照（off / direct=P11 盲重试 / feedback-refine=P15 独立反馈+精炼），等价 --only-levers --levers self-correction
  --best-of-curve [1,2,3,4]     跑 Best-of-N N 成本-收益曲线（默认 N=1,2,3,4；scenario=lever:best-of-n-curve，strategy=n1..n4，按 seed 配对；未指定 --only/--levers 时只跑曲线）
  --best-of <1-4>               覆盖 best-of-n 杠杆 next 臂的 bestOf 为指定 N（legacy 保持 bestOf=0），未指定 --only/--levers 时只跑 best-of-n
  --max-tokens <n>              传给杠杆 worker 的 config.maxTokens 覆盖（默认保持 8192）
  --max-context-tokens <n>      传给杠杆 worker 的 config.maxContextTokens 覆盖
  --thinking-mode <mode>        传给杠杆 worker 的 config.thinkingMode 覆盖（默认保持 auto）
  --models <m1,m2,...>          模型阶梯：按模型登记表条目依次对每个模型完整跑同一 job 矩阵（各自独立子进程与 outDir），汇总 ladder-report.md / ladder-summary.json
  --reference-model <name>      参照模型条目名（与 --models 或逗号分隔的 --model 配合，把强参照模型一并跑同基准做阶梯对照）
  --only-levers                 只跑杠杆、不跑 classic 4 场景；未给 --levers 时默认全部 12 个（离线默认与 npm run phase3:levers 使用）
  --include-classic             离线模式下仍同时带上 classic 4 场景
  --reps <n>                    配对重复次数（1-100，默认 6；离线快速验证建议 1 或 2）
  --concurrency <n>             并发 worker 数（默认 2，建议 1-4）
  --timeout-ms <ms>             单个 worker 超时毫秒数（默认 300000）
  --tag <name>                  运行标签（结果目录名前缀，默认 main）
  --out-dir <dir>               直接指定结果输出目录（优先于默认 .tmp/phase3-ab/<tag>-<model>）
  --dry-run                     只打印将派发的 job 计划 JSON（含每个杠杆两臂 resolveLeverConfig），不创建结果目录、不请求模型
  --list-levers                 列出 12 个杠杆的 id/driver/label/两臂配置并退出（完全离线）
  --help                        显示本说明并退出

失败与退出码：
  失败 worker 自动重试 1 次（仅重试基础设施/无效运行，不重放已成功运行）；仍失败记 infraFailed 并剔除出有效池。
  只要存在 infraFailureCount > 0 或任一评估场景有效配对 paired=0，summary.json 记 ok:false，报告顶部输出失败横幅，进程退出码为 1。
  模型正常执行完毕但任务没做对（taskSuccess=false、setupValid=true）是有效实验样本，不会导致评测基建报错。
  报告输出到 <结果目录>/report.md（如需覆盖 docs/phase3-ab.md 须显式调用 npm run phase3:ab-report -- --out docs/phase3-ab.md）。
`

if (args.help === 'true') {
  console.log(HELP)
  process.exit(0)
}
if (args['list-levers'] === 'true') {
  const lines = LEVER_DEFINITIONS.map(lever => `${lever.id}\t${lever.driver}\t${lever.label}\tlegacy=${JSON.stringify(lever.off)}\tnext=${JSON.stringify(lever.on)}`)
  lines.push(`${SELF_CORRECTION_LEVER.id}\t${SELF_CORRECTION_LEVER.driver}\t${SELF_CORRECTION_LEVER.label}\t三臂=${SELF_CORRECTION_STRATEGIES.join('/')}`)
  lines.push(`best-of-n-curve\troute\tBest-of-N N=1..4 成本-收益曲线\t策略=n1/n2/n3/n4（经 --best-of-curve 启用）`)
  console.log(lines.join('\n'))
  process.exit(0)
}

const allScenarios = ['recall', 'parallel-prompt', 'memory', 'mcp-sched']
const reps = Number(args.reps || 6)
const concurrency = Number(args.concurrency || 2)
const jobTimeoutMs = Number(args['timeout-ms'] || 300_000)
if (!Number.isInteger(reps) || reps < 1 || reps > 100) throw new Error(`reps 必须是 1-100 的整数，收到：${args.reps}`)
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error(`concurrency 必须是 1-16 的整数，收到：${args.concurrency}`)
const tag = String(args.tag || 'main').replace(/[^A-Za-z0-9._-]/g, '_')

const envModelJson = process.env.AB_MODEL_JSON
const offlineMode = args.offline === 'true' || (!envModelJson && !args.model)
const onlyLevers = args['only-levers'] === 'true'

let scenarios: string[]
if (onlyLevers) scenarios = []
else if (args.only) scenarios = String(args.only).split(',').map(s => s.trim()).filter(Boolean)
else if ((offlineMode && !args.levers || args.levers) && args['include-classic'] !== 'true') scenarios = []
else scenarios = [...allScenarios]

let leverIds: string[]
if (args.levers) leverIds = parseLeverSelection(args.levers)
else if (onlyLevers) leverIds = parseLeverSelection('all')
else if (args.only) leverIds = []
else leverIds = parseLeverSelection('all')

if ((args['self-correction'] === 'true' || args['best-of-curve'] !== undefined || args['best-of'] !== undefined) && !args.levers && !args.only && !onlyLevers) { scenarios = []; leverIds = [] }
if (args['self-correction'] === 'true' && !args.levers) leverIds = ['self-correction']
if (args['best-of'] !== undefined && !args.levers) leverIds = ['best-of-n']

const curveJobs: any[] = []
if (args['best-of-curve'] !== undefined) {
  const rawCurve = args['best-of-curve']
  const curveNs = (rawCurve === 'true' || rawCurve === '' || rawCurve === undefined)
    ? [1, 2, 3, 4]
    : String(rawCurve).split(',').map(x => Number(x.trim()))
  if (!curveNs.length || curveNs.some(n => !Number.isInteger(n) || n < 1 || n > 4)) throw new Error(`--best-of-curve 的 N 必须是 1-4 的整数列表，收到：${rawCurve}`)
  const uniqNs = [...new Set(curveNs)].sort((a, b) => a - b)
  for (let seed = 1; seed <= reps; seed++) {
    const ns = seed % 2 === 0 ? [...uniqNs].reverse() : uniqNs
    for (const n of ns) curveJobs.push({ scenario: 'lever:best-of-n-curve', lever: 'best-of-n', driver: 'route', strategy: `n${n}`, seed })
  }
}
if (args['best-of'] !== undefined) {
  const n = Number(args['best-of'])
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new Error(`--best-of 必须是 1-4 的整数，收到：${args['best-of']}`)
}

const jobs: any[] = []
for (const scenario of scenarios) {
  for (let seed = 1; seed <= reps; seed++) {
    const strategies = seed % 2 === 0 ? ['legacy', 'next'] : ['next', 'legacy']
    for (const strategy of strategies) jobs.push({ scenario, strategy, seed })
  }
}
jobs.push(...buildLeverJobs(leverIds, reps))
jobs.push(...curveJobs)

// 模型阶梯模式：对每个学生模型（及可选参照模型）用同一 job 计划独立子进程跑完整评测，再汇总横向阶梯表。
if (args.models || args['reference-model'] || (typeof args.model === 'string' && args.model.includes(','))) {
  const ladderNames = String(args.models || args.model || '').split(',').map(s => s.trim()).filter(Boolean)
  if (args['reference-model'] && !ladderNames.includes(String(args['reference-model']))) ladderNames.push(String(args['reference-model']))
  if (!ladderNames.length) throw new Error('--models 至少给一个模型登记表条目名')
  const { loadModelRegistry, findModelEntry } = await import('../src/model-registry.ts')
  const { models: regModels } = await loadModelRegistry()
  for (const name of ladderNames) {
    const entry: any = findModelEntry(regModels, name)
    if (!entry || !entry.model) throw new Error(`模型登记表里找不到阶梯模型条目：${name}`)
    const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(entry.baseUrl ?? ''))
    if (!entry.apiKey && !isLoopback) throw new Error(`模型条目 ${name} 缺少 apiKey（非 loopback 端点拒绝无 key 调用）`)
  }
  const ladderDir = args['out-dir'] ? path.resolve(rootDir, String(args['out-dir'])) : path.join(rootDir, '.tmp', 'phase3-ab', `ladder-${tag}`)
  await mkdir(ladderDir, { recursive: true })
  const valueFlags = new Set(['models', 'reference-model', 'model', 'out-dir', 'tag'])
  const forwardArgs = []
  const rawArgv = process.argv.slice(2)
  for (let i = 0; i < rawArgv.length; i += 1) {
    const cur = rawArgv[i]
    if (cur.startsWith('--')) {
      const key = cur.slice(2).split('=')[0]
      if (valueFlags.has(key)) {
        if (!cur.includes('=') && rawArgv[i + 1] !== undefined && !rawArgv[i + 1].startsWith('--')) i += 1
        continue
      }
    }
    forwardArgs.push(cur)
  }
  const entries = []
  for (const name of ladderNames) {
    const subDir = path.join(ladderDir, name.replace(/[^A-Za-z0-9._-]/g, '_'))
    const role = name === String(args['reference-model'] || '') ? 'reference' : 'student'
    console.log(`\n[ladder] 开始模型 ${name}（${role}） -> ${subDir}`)
    const code = await new Promise(resolve => {
      const child = spawn(process.execPath, [path.join(rootDir, 'scripts/phase3-ab.ts'), ...forwardArgs, '--model', name, '--tag', `${tag}-${name}`, '--out-dir', subDir], {
        cwd: rootDir,
        env: { ...process.env, AB_MODEL_JSON: '' },
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      child.on('close', c => resolve(c ?? 1))
      child.on('error', () => resolve(1))
    })
    let sum = null
    try { sum = JSON.parse(await readFile(path.join(subDir, 'summary.json'), 'utf8')) } catch { /* 子进程未产出 summary 时按失败记录 */ }
    const entryOk = code === 0 && Boolean(sum?.ok)
    entries.push({ name, role, dir: subDir, exitCode: code, ok: entryOk, summary: sum })
    console.log(`[ladder] 模型 ${name} 结束：exit=${code} ok=${entryOk}`)
  }
  const ladderOk = entries.every(e => e.ok)
  const ladderJson = { ok: ladderOk, referenceModel: args['reference-model'] || null, tag, reps, levers: leverIds, models: ladderNames, entries: entries.map(e => ({ name: e.name, role: e.role, dir: e.dir, exitCode: e.exitCode, ok: e.ok, summary: e.summary })) }
  await writeFile(path.join(ladderDir, 'ladder-summary.json'), JSON.stringify(ladderJson, null, 2), 'utf8')
  const md = ['# 学生模型 × 参照模型阶梯对照报告', '', `- 生成时间：${new Date().toISOString()}`, `- 总体有效性：${ladderOk ? '全部模型有效性门禁通过' : '存在模型运行失败/infra 失败/零配对，禁止解读为模型能力差异'}`, `- 参照模型：${args['reference-model'] || '（未单独指定）'}`, `- 杠杆：${leverIds.join(', ') || '（无）'}；每臂配对 reps=${reps}`, '']
  const allScKeys = [...new Set(entries.flatMap(e => Object.keys(e.summary?.summary ?? {})))]
  md.push('## 各模型 × 场景 × 臂外部任务成功率与 token 开销', '')
  for (const sc of allScKeys) {
    md.push(`### ${sc}`, '', '| 模型 | 角色 | 运行有效 | 各臂外部成功率（clean n） | tokens/task 均值 | 关键配对 McNemar p（Holm） |')
    md.push('|---|---|---|---|---|---|')
    for (const e of entries) {
      const cell = e.summary?.summary?.[sc]
      if (!cell) { md.push(`| ${e.name} | ${e.role} | ${e.ok ? '是' : '否'} | 无数据 | — | — |`); continue }
      const arms = (cell.strategies ?? ['legacy', 'next']).filter(st => cell[st] && typeof cell[st] === 'object' && 'taskSuccessRate' in cell[st])
      const armText = arms.map(st => `${st}=${cell[st].taskSuccessRate}(${cell[st].taskSuccessCount})`).join('；')
      const tokText = arms.map(st => `${st}=${cell[st].tokensMean}`).join('；')
      const pairs = cell.pairwise ?? [{ name: 'legacy vs next', taskSuccessMcNemar: cell.taskSuccessMcNemar }]
      const pText = pairs.map(p => `${p.name}: ${p.taskSuccessMcNemar?.p ?? 'n/a'}（${p.taskSuccessMcNemar?.holmP ?? 'n/a'}）`).join('<br>')
      md.push(`| ${e.name} | ${e.role} | ${e.ok ? '是' : '否'} | ${armText} | ${tokText} | ${pText} |`)
    }
    md.push('')
  }
  md.push('## P15（feedback-refine）对 P11（direct）外部成功率差与反馈开销（存在 self-correction 时）', '', '| 模型 | off 成功率 | P11 成功率 | P15 成功率 | P15-P11 成功率差 | P15 相对 P11 总 token 变化 | P15 反馈步骤 tokens 均值 | P11 额外重试 tokens 均值 | P15 额外反馈 tokens 均值 |', '|---|---|---|---|---|---|---|---|---|')
  for (const e of entries) {
    const cell = e.summary?.summary?.['lever:self-correction']
    if (!cell?.['feedback-refine'] || !cell?.direct) continue
    const p15 = cell['feedback-refine'], p11 = cell.direct, off = cell.off
    const diff = ((Number(p15.taskSuccessWilson?.rate ?? 0) - Number(p11.taskSuccessWilson?.rate ?? 0)) * 100).toFixed(1)
    const relTok = p11.tokensMean > 0 ? `${(((p15.tokensMean - p11.tokensMean) / p11.tokensMean) * 100).toFixed(1)}%` : 'n/a'
    md.push(`| ${e.name} | ${off?.taskSuccessRate ?? 'n/a'} | ${p11.taskSuccessRate} | ${p15.taskSuccessRate} | ${Number(diff) >= 0 ? '+' : ''}${diff}pp | ${relTok} | ${p15.feedbackTokensMean ?? 0} | ${p11.selfCorrectionExtraTokensMean ?? 0} | ${p15.selfCorrectionExtraTokensMean ?? 0} |`)
  }
  md.push('')
  await writeFile(path.join(ladderDir, 'ladder-report.md'), md.join('\n'), 'utf8')
  console.log(`\n[ladder] 阶梯汇总已写入 ${path.join(ladderDir, 'ladder-summary.json')} 与 ladder-report.md`)
  if (!ladderOk) process.exitCode = 1
  process.exit(ladderOk ? 0 : 1)
}

if (jobs.length === 0) throw new Error('评测 job 列表为空，拒绝空跑并产出虚假的 ok:true；请检查 --levers / --only / --self-correction / --best-of-curve 参数')
const modelName = args.model || (offlineMode ? 'offline-local-ab' : 'env-model')
let outDir = args['out-dir'] ? path.resolve(rootDir, String(args['out-dir'])) : path.join(rootDir, '.tmp', 'phase3-ab', `${tag}-${String(modelName).replace(/[^A-Za-z0-9._-]/g, '_')}`)

if (args['dry-run'] === 'true') {
  console.log(JSON.stringify({
    model: modelName, offline: offlineMode, reps, concurrency, scenarios, levers: leverIds,
    jobs: jobs.map(job => ({ ...job, ...(job.lever ? resolveLeverConfig(job.lever, job.strategy) : {}) })),
  }, null, 2))
  process.exit(0)
}

let modelConfig: any
let modelEntryName = null
if (args.model && args.offline === 'true') {
  // --offline 与 --model 同时给出时仍尊重 --offline 跑本地回环，但 --model 作为展示名；显式注册表直连请去掉 --offline。
  modelConfig = { provider: 'openai', baseUrl: 'mock://', model: 'offline-local-ab', apiKey: '', mock: true }
} else if (envModelJson) {
  modelConfig = JSON.parse(envModelJson)
  if (!modelConfig || typeof modelConfig !== 'object' || (!modelConfig.model && modelConfig.mock !== true)) {
    throw new Error('AB_MODEL_JSON 不是有效的模型配置 JSON（需要 model 字段或 mock:true）')
  }
} else if (args.model || !offlineMode) {
  const { loadModelRegistry, findModelEntry } = await import('../src/model-registry.ts')
  const { models } = await loadModelRegistry()
  const entry: any = findModelEntry(models, modelName)
  if (!entry || !entry.model) throw new Error(`模型登记表里找不到模型条目：${modelName}（可用 --offline 或 AB_MODEL_JSON 指定模型）`)
  const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(entry.baseUrl ?? ''))
  if (!entry.apiKey && !isLoopback) {
    throw new Error(`模型条目 ${modelName} 缺少 apiKey：请在 models.json 配置 apiKey，或用 AB_MODEL_JSON 传入完整模型配置`)
  }
  modelEntryName = entry.name ?? modelName
  modelConfig = {
    provider: entry.provider ?? 'openai',
    baseUrl: entry.baseUrl,
    model: entry.model,
    apiKey: entry.apiKey ?? '',
    ...(entry.pricing ? { pricing: entry.pricing } : {}),
  }
  const overrideKey = args.useEnvKey === 'anthropic' ? process.env.ANTHROPIC_AUTH_TOKEN : null
  if (args.useEnvKey === 'anthropic' && !overrideKey) throw new Error('环境变量 ANTHROPIC_AUTH_TOKEN 未设置')
  if (overrideKey) {
    if (process.env.ANTHROPIC_BASE_URL) modelConfig.baseUrl = process.env.ANTHROPIC_BASE_URL
    modelConfig.apiKey = overrideKey
  }
} else {
  modelConfig = { provider: 'openai', baseUrl: 'mock://', model: 'offline-local-ab', apiKey: '', mock: true }
}
const modelJson = JSON.stringify(modelConfig)
if (!args['out-dir']) {
  const labelModel = args.model && args.offline !== 'true' ? args.model : (modelConfig.model || modelName)
  outDir = path.join(rootDir, '.tmp', 'phase3-ab', `${tag}-${String(labelModel).replace(/[^A-Za-z0-9._-]/g, '_')}`)
}
await mkdir(outDir, { recursive: true })

// 角色模型覆盖：父进程从模型登记表解析成具体 {provider, baseUrl, model, apiKey}，通过独立环境变量透传给每个 worker。
async function resolveRoleEntry(registryName, flagLabel) {
  const { loadModelRegistry, findModelEntry } = await import('../src/model-registry.ts')
  const { models } = await loadModelRegistry()
  const entry: any = findModelEntry(models, registryName)
  if (!entry || !entry.model || !entry.baseUrl) throw new Error(`${flagLabel} 在模型登记表里找不到有效条目：${registryName}`)
  return { provider: entry.provider ?? 'openai', baseUrl: entry.baseUrl, model: entry.model, apiKey: entry.apiKey ?? '' }
}
const roleChildEnv: Record<string, string> = {}
const roleModelSummary: any = {
  summarizer: envModelJson || offlineMode || args.offline ? (process.env.AB_SUMMARIZER_MODEL_JSON ? 'env:AB_SUMMARIZER_MODEL_JSON' : '本地回环摘要角色服务') : '与主模型同端点（可由 --summarizer-model 覆盖）',
  verifier: envModelJson || offlineMode || args.offline ? (process.env.AB_VERIFIER_MODEL_JSON ? 'env:AB_VERIFIER_MODEL_JSON' : '本地回环验证/critic 角色服务') : '与主模型同端点（可由 --verifier-model 覆盖）',
}
if (args['role-model']) {
  const entry = await resolveRoleEntry(args['role-model'], '--role-model')
  roleChildEnv.AB_SUMMARIZER_MODEL_JSON = JSON.stringify(entry)
  roleChildEnv.AB_VERIFIER_MODEL_JSON = JSON.stringify(entry)
  roleModelSummary.summarizer = roleModelSummary.verifier = `${args['role-model']} (${entry.model} @ ${entry.baseUrl})`
}
if (args['summarizer-model']) {
  const entry = await resolveRoleEntry(args['summarizer-model'], '--summarizer-model')
  roleChildEnv.AB_SUMMARIZER_MODEL_JSON = JSON.stringify(entry)
  roleModelSummary.summarizer = `${args['summarizer-model']} (${entry.model} @ ${entry.baseUrl})`
}
if (args['verifier-model']) {
  const entry = await resolveRoleEntry(args['verifier-model'], '--verifier-model')
  roleChildEnv.AB_VERIFIER_MODEL_JSON = JSON.stringify(entry)
  roleModelSummary.verifier = `${args['verifier-model']} (${entry.model} @ ${entry.baseUrl})`
}

function runWorker(job) {
  const baseName = `${job.scenario}-${job.strategy}-s${job.seed}`.replace(/[^A-Za-z0-9._-]/g, '_')
  const outFile = path.join(outDir, `${baseName}.json`)
  const script = job.lever ? 'scripts/phase3-lever-worker.ts' : 'scripts/phase3-ab-worker.ts'

  const attemptOnce = async attempt => {
    // 每次尝试前清掉同名旧文件，防止本次进程在写盘前崩溃却读到上一轮残留 JSON。
    await rm(outFile, { force: true }).catch(() => {})
    return new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [
        path.join(rootDir, script),
        '--scenario', job.scenario, '--strategy', job.strategy, '--seed', String(job.seed),
        '--out', path.relative(rootDir, outFile),
        ...(job.lever ? ['--lever', job.lever] : []),
        ...(job.lever && args['max-tokens'] !== undefined ? ['--max-tokens', String(args['max-tokens'])] : []),
        ...(job.lever && args['max-context-tokens'] !== undefined ? ['--max-context-tokens', String(args['max-context-tokens'])] : []),
        ...(job.lever && args['thinking-mode'] !== undefined ? ['--thinking-mode', String(args['thinking-mode'])] : []),
        ...(job.lever === 'best-of-n' && args['best-of'] !== undefined ? ['--best-of', String(args['best-of'])] : []),
      ], {
        cwd: rootDir,
        env: { ...process.env, ...roleChildEnv, AB_MODEL_JSON: modelJson },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4000) })
      child.stdout.on('data', () => {})
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill('SIGKILL') } catch { /* 子进程可能已退出，无需处理 */ }
        const err: any = new Error(`worker 超时（${Math.round(jobTimeoutMs / 1000)}s）`)
        err.infraKind = 'timeout'
        reject(err)
      }, jobTimeoutMs)
      child.on('error', error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`worker 进程启动失败：${error.message}`))
      })
      child.on('close', code => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        readFile(outFile, 'utf8').then(text => {
          let raw: any = null
          try { raw = JSON.parse(text) } catch (error: any) {
            return reject(new Error(`worker 结果不可读（exit ${code}）：${error.message}；stderr=${stderr.slice(-240)}`))
          }
          const sendError = raw?.sendError ? String(raw.sendError) : ''
          const setupBad = raw?.setupValid === false
          if (code !== 0 || sendError || setupBad) {
            const reason = sendError
              || (setupBad ? `setupValid=false（gradeNote=${String(raw?.gradeNote ?? '').slice(0, 240)}）` : '')
              || stderr.slice(-240)
              || '无错误详情'
            const err: any = new Error(`worker 未产生有效样本（exit ${code}, setupValid=${raw?.setupValid}, infraRetriesBefore=${attempt}）：${reason.slice(0, 500)}`)
            err.infraKind = setupBad && !sendError ? 'setup-invalid' : 'infra'
            return reject(err)
          }
          return resolve({ ...raw, scenario: job.scenario, strategy: job.strategy, seed: job.seed, infraRetries: attempt, infraFailed: false })
        }).catch(error => reject(new Error(`worker 结果文件读取失败（exit ${code}）：${error.message}；stderr=${stderr.slice(-300)}`)))
      })
    })
  }

  return (async () => {
    let lastError: any = null
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await attemptOnce(attempt)
      } catch (error) {
        lastError = error
        if (attempt === 0) {
          console.warn(`[retry] ${baseName} 首次运行失败（${String(error.message).slice(0, 160)}），重试 1 次`)
        }
      }
    }
    return {
      ...job,
      model: modelConfig.model,
      infraFailed: true,
      infraKind: lastError?.infraKind ?? 'infra',
      setupValid: false,
      sendError: String(lastError?.message ?? lastError),
      error: String(lastError?.message ?? lastError),
      gradeNote: String(lastError?.message ?? lastError),
      infraRetries: 1,
      taskSuccess: null,
      tokensTotal: null,
    }
  })()
}

const results: any[] = []
let cursor = 0
const workerCount = Math.min(concurrency, Math.max(1, jobs.length))
const persistPartial = async () => {
  await writeFile(path.join(outDir, 'partial-results.json'), JSON.stringify(results, null, 2), 'utf8')
}

async function runPool() {
  while (cursor < jobs.length) {
    const job = jobs[cursor]
    cursor += 1
    const report = await runWorker(job)
    results.push(report)
    const label = `[${results.length}/${jobs.length}] ${job.scenario}/${job.strategy}/seed=${job.seed}`
    if (report.infraFailed) {
      console.error(`${label} -> INFRA FAILED（已剔除出有效统计池）: ${String(report.sendError).slice(0, 180)}`)
    } else {
      console.log(`${label} -> success=${report.taskSuccess} setupValid=${report.setupValid} tokens=${report.tokensTotal} calls=${report.modelCalls} roleCalls=${report.roleModelCalls ?? ''} verifyAttempts=${report.verifyAttempts} rework=${report.reworkAfterVerify} retries=${report.infraRetries} ms=${report.wallMs}`)
    }
    await persistPartial()
  }
}

const startedAt = Date.now()
await Promise.all(Array.from({ length: workerCount }, () => runPool()))
await writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2), 'utf8')

const isCleanRun = run => Boolean(run) && !run.infraFailed && !run.sendError && run.setupValid !== false
const infraFailures = results.filter(r => !isCleanRun(r) && (r.infraFailed || Boolean(r.sendError)))
const setupInvalidRuns = results.filter(r => isCleanRun(r) === false && !r.infraFailed && !r.sendError && r.setupValid === false)

const mean = list => (list.length ? list.reduce((a, b) => a + (Number(b) || 0), 0) / list.length : 0)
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
const allSummaryScenarios = [...new Set([...scenarios, ...leverIds.map(id => `lever:${id}`), ...jobs.map(job => job.scenario)])]

const summary: Record<string, any> = {}
const comparisons: any[] = []
const allPairwiseRefs: any[] = []
for (const scenario of allSummaryScenarios) {
  const scenarioRuns = results.filter(r => r.scenario === scenario)
  const expectedFromJobs = [...new Set(jobs.filter(j => j.scenario === scenario).map(j => j.strategy))]
  const leverId = scenario.startsWith('lever:') ? scenario.slice(6) : ''
  const lever = leverId ? leverById(leverId) : null
  const strategies = canonicalStrategies(scenario, leverId, expectedFromJobs.length ? expectedFromJobs : scenarioRuns.map(r => r.strategy))
  const armPool: Record<string, any[]> = {}
  summary[scenario] = {}
  for (const strategy of strategies) {
    const armAll = scenarioRuns.filter(r => r.strategy === strategy)
    const pool = armAll.filter(isCleanRun)
    armPool[strategy] = pool
    const n = pool.length
    const verified = pool.filter(r => r.verifiedAtLeastOnce).length
    const reworks = pool.filter(r => r.reworkAfterVerify).length
    const successes = pool.filter(r => r.taskSuccess === true).length
    summary[scenario][strategy] = {
      n,
      excludedInfraFailures: armAll.filter(r => r.infraFailed || Boolean(r.sendError)).length,
      excludedInvalidSetup: armAll.filter(r => !r.infraFailed && !r.sendError && r.setupValid === false).length,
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
      taskSuccessWilson: wilsonInterval(successes, n),
      reworkAfterVerifyRate: verified > 0 ? pct(reworks, verified) : 'n/a (0 次验证通过)',
      reworkRaw: `${reworks}/${verified}`,
      reworkAllRunsRate: pct(reworks, n),
      passedFirstVerifyRate: pct(pool.filter(r => r.passedFirstVerify).length, n),
      verifyAttemptRate: pct(pool.filter(r => r.verifyAttempted).length, n),
      toolCallsMean: Number(mean(pool.map(r => r.toolCalls || 0)).toFixed(2)),
      toolErrorsMean: Number(mean(pool.map(r => r.toolErrors || 0)).toFixed(2)),
      recallCallsMean: Number(mean(pool.map(r => r.recallCalls || 0)).toFixed(2)),
      memoryCallsMean: Number(mean(pool.map(r => r.memoryCalls || 0)).toFixed(2)),
      memoryTargetInContextRate: scenario === 'memory' ? pct(pool.filter(r => r.memoryInContext === true).length, n) : 'n/a',
      maxBatchToolsMean: Number(mean(pool.map(r => r.maxBatchTools || 0)).toFixed(2)),
      mcpMaxConcurrencyMean: Number(mean(pool.map(r => r.mcpMaxConcurrency || 0)).toFixed(2)),
      ...armExtraMetrics(pool),
    }
  }

  // 严格按 seed 配对有效样本：缺臂、infra 失败或 setupValid=false 的 seed 一律不进配对。
  const pairSpecs = pairSpecsFor(scenario, leverId, strategies)
  const pairwise = computePairStats(pairSpecs, armPool)
  const primary = pairwise[0] ?? null
  const twoArm = isTwoArmLegacyNext(strategies)
  const mechanismSummary = lever ? Object.fromEntries((lever.mechanismKeys ?? []).map(key => [
    key,
    twoArm
      ? { legacy: armPool.legacy?.map(r => r.mechanism?.[key]) ?? [], next: armPool.next?.map(r => r.mechanism?.[key]) ?? [] }
      : Object.fromEntries(strategies.map(strategy => [strategy, armPool[strategy].map(r => r.mechanism?.[key])])),
  ])) : null

  const pairedCount = twoArm ? (primary?.paired ?? 0) : Math.min(...(pairwise.length ? pairwise.map(p => p.paired) : [0]))
  summary[scenario].strategies = strategies
  summary[scenario].paired = pairedCount
  summary[scenario].primaryPair = primary?.name ?? null
  summary[scenario].pairwise = pairwise
  summary[scenario].taskSuccessMcNemar = primary?.taskSuccessMcNemar ?? mcnemarPaired([], [])
  summary[scenario].reworkMcNemar = primary?.reworkMcNemar ?? mcnemarPaired([], [])
  summary[scenario].tokensMeanDiffPct = primary?.tokensMeanDiffPct ?? null
  summary[scenario].mechanismSummary = mechanismSummary

  const armsMap = twoArm ? { legacy: summary[scenario].legacy, next: summary[scenario].next } : Object.fromEntries(strategies.map(strategy => [strategy, summary[scenario][strategy]]))
  comparisons.push({
    scenario,
    lever: leverId || null,
    label: scenario === 'lever:best-of-n-curve' ? 'Best-of-N N 成本-收益曲线（离线可控候选分歧模拟：n1 候选1为舍入局部解，候选≥2含精确短 diff 解）' : (scenarioNames[scenario] ?? lever?.label ?? scenario),
    paired: pairedCount,
    strategies,
    arms: armsMap,
    taskSuccessMcNemar: summary[scenario].taskSuccessMcNemar,
    reworkMcNemar: summary[scenario].reworkMcNemar,
    tokensMeanDiffPct: summary[scenario].tokensMeanDiffPct,
    mechanismSummary,
    pairwise,
    successBasis: lever?.successBasis ?? '外部隐藏 grader 核对磁盘产物与任务验收（各臂同一把尺子）',
  })
  for (const item of pairwise) allPairwiseRefs.push(item.taskSuccessMcNemar)
}

// Holm 多重比较校正：作用域为本次所有场景全部 pairwise taskSuccess 检验的非空 McNemar p 值族；同一对象引用同步回写 summary/comparisons。
const uniqueMcNemarRefs = [...new Set(allPairwiseRefs)]
const testableRefs = uniqueMcNemarRefs.filter(m => m && Number.isFinite(m.p))
const holmValues = holmAdjust(testableRefs.map(m => m.p))
testableRefs.forEach((m, i) => { m.holmP = holmValues[i] })
for (const m of uniqueMcNemarRefs) {
  if (m && !('holmP' in m)) m.holmP = null
}

const zeroPairedScenarios = comparisons.filter(item => {
  const list = item.pairwise ?? []
  return list.length === 0 || list.some(pair => pair.paired === 0)
}).map(item => item.scenario)
const ok = infraFailures.length === 0 && zeroPairedScenarios.length === 0
const summaryDoc = {
  ok,
  model: modelConfig.model,
  baseUrl: modelConfig.baseUrl,
  modelEntry: modelEntryName,
  offline: Boolean(modelConfig.mock || offlineMode),
  roleModels: roleModelSummary,
  tag, reps, concurrency,
  levers: leverIds,
  scenarios,
  durationMin: Number(((Date.now() - startedAt) / 60000).toFixed(2)),
  totalJobCount: jobs.length,
  validRunCount: results.filter(isCleanRun).length,
  infraFailureCount: infraFailures.length,
  setupInvalidCount: setupInvalidRuns.length,
  infraFailures,
  zeroPairedScenarios,
  summary,
  comparisons,
  results,
}
await writeFile(path.join(outDir, 'summary.json'), JSON.stringify(summaryDoc, null, 2), 'utf8')
await writeFile(path.join(outDir, 'infra-failures.json'), JSON.stringify({ ok, infraFailureCount: infraFailures.length, infraFailures, zeroPairedScenarios }, null, 2), 'utf8')

const reportPath = path.join(outDir, 'report.md')
const reportRun = spawnSync(process.execPath, [
  path.join(rootDir, 'scripts/phase3-ab-report.ts'),
  '--dir', outDir,
  '--out', reportPath,
  '--no-fail-exit',
], { cwd: rootDir, encoding: 'utf8', timeout: 60_000 })

console.log(`\nSummary written to ${path.join(outDir, 'summary.json')} (${((Date.now() - startedAt) / 60000).toFixed(2)} min)`)
if (reportRun.error || reportRun.status !== 0) {
  console.error(`[phase3-ab] 报告生成失败（status=${reportRun.status}）：${reportRun.error?.message ?? ''}\n${String(reportRun.stderr ?? '').slice(-3000)}`)
  throw new Error('phase3-ab-report.ts 未成功生成 report.md，拒绝宣称报告已写出')
}
console.log(`Report written to ${reportPath}`)
if (!ok) {
  console.error('\n==================== 评测未通过有效性门禁（禁止解读为“无显著差异”） ====================')
  if (infraFailures.length) {
    console.error(`存在 ${infraFailures.length} 个基础设施/运行失败样本（重试后仍失败或 sendError/setupValid 无效），已从成功率与 token 统计剔除：`)
    for (const failure of infraFailures) {
      console.error(`  - ${failure.scenario}/${failure.strategy}/seed=${failure.seed} [${failure.infraKind ?? 'infra'}]: ${String(failure.sendError ?? failure.error ?? '').slice(0, 300)}`)
    }
  }
  if (zeroPairedScenarios.length) {
    console.error(`以下场景有效配对为 0，无法做任何统计推断：${zeroPairedScenarios.join(', ')}`)
  }
  console.error(`失败证据已保存至 ${path.join(outDir, 'infra-failures.json')} 与 results.json；详情见 ${reportPath}`)
  console.error('======================================================================================\n')
  process.exitCode = 1
}
