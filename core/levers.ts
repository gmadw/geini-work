// AI生成
export const LEVER_DEFINITIONS = Object.freeze([
  {
    id: 'aci-edit-feedback', label: 'Edit 失配反馈', driver: 'agent',
    on: { aciEditFeedback: true }, off: { aciEditFeedback: false },
    mechanismKeys: ['editFeedback'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader）。模型故意先给错 old_string：反馈开启时从 [closest 1:] 纠正只需 1 次失配，关闭时盲猜 3 次才回读，两臂产物最终均可修好（本杠杆看 editFeedback 与失配次数差异，不把 taskSuccess 人为做成差异）。',
  },
  {
    id: 'aci-strict-edit', label: 'Edit 未读防呆', driver: 'agent',
    on: { aciStrictEdit: true }, off: { aciStrictEdit: false },
    mechanismKeys: ['strictUnreadBlock'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader）。策略首轮未 Read 直接 Edit：strict 开启被 has not been Read 拦截后转 Read 再改，关闭时直接改成功；两臂最终都修好（本杠杆看 strictUnreadBlock 与路径/成本差异）。',
  },
  {
    id: 'aci-static-diagnostics', label: '编辑后静态诊断', driver: 'agent',
    on: { aciStaticDiagnostics: true }, off: { aciStaticDiagnostics: false },
    mechanismKeys: ['staticDiagnostics'],
    successBasis: '外部隐藏 grader 测折扣行为 + node --check src/probe.mjs 语法核验（两臂同一 grader）。工作区 verify.mjs 只测 calc.mjs；静态诊断开启时模型从 [static diagnostics:] 发现 probe.mjs 括号破坏并修复，关闭时不知情留下坏语法文件，外部 grader 判负。',
  },
  {
    id: 'symbol-tools', label: '内置符号导航', driver: 'agent',
    on: { symbolTools: true }, off: { symbolTools: false },
    mechanismKeys: ['symbolToolOk', 'symbolCalls'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader）。模型先调 FindSymbol：开启时成功定位（symbolToolOk=true），关闭时报禁用并回退 Read 修复，两臂均可修好（看 symbolToolOk 与工具错误数差异）。',
  },
  {
    id: 'lessons-online', label: '错误经验在线回灌', driver: 'agent',
    on: { lessonsOnline: true }, off: { lessonsOnline: false },
    mechanismKeys: ['onlineHint'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader），工作区预置真实签名/错误类的修复缓存。首次 Edit 失配后，开启时工具结果回灌 [verified repair history] 引导立即修复（1 次失配），关闭时盲猜 3 次（onlineHint=false）。',
  },
  {
    id: 'summarizer-model', label: '摘要模型卸载', driver: 'agent', roleModel: true,
    on: { summarizerModel: '$ROLE' }, off: { summarizerModel: '' },
    mechanismKeys: ['summarizerModelCalls', 'summarizerRoleServerRequests'],
    successBasis: '外部隐藏 grader 校验 release.txt 精确等于压缩前植入的 RELEASE_* 发布凭据（两臂同一 grader）。两臂压缩后摘要都须保留凭据、模型都能写出 release.txt（本杠杆看 summarizerModelCalls 与角色服务请求数：next 走独立角色模型，legacy 回退主模型）。',
  },
  {
    id: 'verify-strict', label: '干净上下文严格整改', driver: 'strict-run',
    on: { verifyStrict: true, thinkingMode: 'auto' }, off: { verifyStrict: false },
    mechanismKeys: ['cleanContinuation', 'status'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader，作用于共享工作区最终磁盘）。两臂首轮 worker 都以错误修改 + 未验证收尾触发监督第 2 轮：next 干净上下文严格整改真正修复公式并通过测试，legacy 非干净续做仍未修好 → 外部 grader 对称判 next=true、legacy=false。',
  },
  {
    id: 'handoff-audit', label: 'handoff 机器核验', driver: 'route',
    on: { handoffAudit: true }, off: { handoffAudit: false },
    mechanismKeys: ['auditBlocked', 'recordOk'],
    successBasis: '外部隐藏 grader 测试工作区折扣行为（两臂同一 grader，不引用 strategy）。上游交接清单虚报且补丁把正确公式改回 bug：next 审计在模型调用前拦截（auditBlocked=true、0 模型调用为真实拦截结果），工作区保持正确判 true；legacy 不审计放行，worker 应用坏补丁破坏工作区判 false。',
  },
  {
    id: 'compute-policy', label: '过程信号思考升档', driver: 'agent',
    on: { computePolicy: true, computePolicyInitial: 'low', thinkingMode: 'auto' }, off: { computePolicy: false, thinkingMode: 'auto' },
    mechanismKeys: ['computeLevels', 'computeRequestEfforts'],
    successBasis: '外部隐藏 grader 测试折扣行为（两臂同一 grader）。策略先真实失败验收测试再 2 次失配 Edit 驱动失败信号累积：next 从 low 起步按 medium→high→max 真实升档（请求 reasoning_effort 同步变化），legacy computeLevels 为空（不锁 thinkingMode=off，修掉了原先 off 下必假的 ["off"]）。',
  },
  {
    id: 'aspect-verifiers', label: '多面独立验证器', driver: 'verify',
    on: { aspectVerifiers: true }, off: { aspectVerifiers: false },
    mechanismKeys: ['aspectsPresent', 'verificationOverall'],
    successBasis: 'taskSuccess = (Verify overall === pass) 且外部隐藏 grader 确认被验代码真实正确（两臂同一口径）。所有 fixture 均为干净 git 基线（修掉原先非 git 导致 contract 恒 unknown 的必假 bug）；next 叠加 dynamic/contract/critic 分面（aspectsPresent=true）。',
  },
  {
    id: 'verifier-model', label: '独立 critic 模型', driver: 'verify', roleModel: true,
    on: { verifierModel: '$ROLE', aspectVerifiers: true }, off: { verifierModel: '', aspectVerifiers: true },
    mechanismKeys: ['criticModelCalls', 'verifierRoleServerRequests'],
    successBasis: 'taskSuccess = (Verify overall === pass) 且外部隐藏 grader 确认被验代码正确（两臂同一口径）。两臂都开 aspectVerifiers；next 的 critic 走独立 verifierModel（独立 model/baseUrl，criticModelCalls 计入全树 usageTracker 的角色桶并由角色服务请求日志交叉印证），legacy critic 走子代理（criticModelCalls=0 但其子代理 token 计入总量）。',
  },
  {
    id: 'best-of-n', label: 'worktree Best-of-N', driver: 'route',
    on: {}, off: {},
    taskOn: { bestOf: 2, worktree: true, worktreeAutoMerge: false }, taskOff: { bestOf: 0, worktree: true, worktreeAutoMerge: false },
    mechanismKeys: ['bestOfWinner', 'bonCandidateCount'],
    successBasis: '两臂同一把尺子：把实际产出候选/获胜者的真实补丁（patch.diff）打到干净基线副本上 git apply 后跑外部隐藏 grader（不依赖 worktree 自动合并）。候选全部修好则两臂 taskSuccess 均为 true（诚实结果），差异体现在真实候选数（2 vs 1）、token/工具成本与获胜选择记录（bestOfWinner）。',
  },
])

// 三臂自纠错开关独立导出：不放进 LEVER_DEFINITIONS（保持既有 12 个两臂杠杆 'all' 矩阵与兼容契约不变）。
export const SELF_CORRECTION_STRATEGIES = Object.freeze(['off', 'direct', 'feedback-refine'])
export const SELF_CORRECTION_LEVER = Object.freeze({
  id: 'self-correction', label: '自纠错三臂（off / P11 盲重试 / P15 反馈精炼）', driver: 'agent',
  strategies: SELF_CORRECTION_STRATEGIES,
  agentByStrategy: Object.freeze({
    off: { selfCorrectionMode: 'off' },
    direct: { selfCorrectionMode: 'direct' },
    'feedback-refine': { selfCorrectionMode: 'feedback-refine' },
  }),
  on: { selfCorrectionMode: 'feedback-refine' }, off: { selfCorrectionMode: 'off' },
  mechanismKeys: ['selfCorrectionMode', 'selfCorrectionRounds', 'feedbackSteps', 'initialExternalPass', 'finalExternalPass'],
  successBasis: '三臂同模型、同初稿（Math.round 舍入折扣额：通过公开整数测试 verify.mjs 但败于外部隐藏小数断言 73.5*12.5%=64.3125）、同一把外部隐藏 grader（工作区外独立子进程）。off 不重试；direct（P11）把不含验证器错误输出的通用重答指令塞回原上下文；feedback-refine（P15）先用独立无历史请求跑结构化反馈步骤（含验证器失败输出与真实文件摘录），再把结构化反馈注入原上下文精炼。taskSuccess 只由外部 grader 判定，不看模型自评。',
})

export const BON_N_STRATEGIES = Object.freeze(['n1', 'n2', 'n3', 'n4'])

export function leverById(id): any {
  return LEVER_DEFINITIONS.find(lever => lever.id === id) ?? (id === SELF_CORRECTION_LEVER.id ? SELF_CORRECTION_LEVER : null)
}

export function leverStrategiesFor(lever, requested) {
  const list = requested?.length ? requested : (lever?.id === 'self-correction' ? [...SELF_CORRECTION_STRATEGIES] : (lever?.strategies ?? ['legacy', 'next']))
  if (lever?.id === 'self-correction') return SELF_CORRECTION_STRATEGIES.filter(s => list.includes(s))
  if (lever?.id === 'best-of-n') return BON_N_STRATEGIES.filter(s => list.includes(s))
  return ['legacy', 'next'].filter(s => list.includes(s))
}

export function parseLeverSelection(raw) {
  if (!raw || raw === 'all') return LEVER_DEFINITIONS.map(lever => lever.id)
  const tokens = String(raw).split(',').map(id => id.trim()).filter(Boolean)
  const unknown = tokens.filter(id => id !== 'all' && !leverById(id))
  if (unknown.length) throw new Error(`未知杠杆：${unknown.join('、')}；用 --list-levers 查看可选值`)
  const expanded = tokens.flatMap(id => id === 'all' ? LEVER_DEFINITIONS.map(lever => lever.id) : [id])
  return [...new Set(expanded)]
}

export function resolveLeverConfig(id, strategy, { roleModel = 'phase3-role-model' } = {}) {
  const lever = leverById(id)
  if (!lever) throw new Error(`未知杠杆：${id}`)
  if (id === 'self-correction') {
    if (!SELF_CORRECTION_STRATEGIES.includes(strategy)) throw new Error(`self-correction 的臂必须是 off / direct / feedback-refine 之一，收到：${strategy}`)
    return { agent: { ...(lever.agentByStrategy[strategy] ?? {}), selfCorrectionMaxRounds: 2 }, task: {} }
  }
  if (id === 'best-of-n' && /^n[1-4]$/.test(String(strategy))) {
    return { agent: {}, task: { bestOf: Number(String(strategy).slice(1)), worktree: true, worktreeAutoMerge: false } }
  }
  if (strategy !== 'legacy' && strategy !== 'next') throw new Error(`未知 A/B 臂：${strategy}`)
  const enabled = strategy === 'next'
  const patch = enabled ? lever.on : lever.off
  const replaceRole = value => value === '$ROLE' ? roleModel : value
  return {
    agent: Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, replaceRole(value)])),
    task: enabled ? { ...(lever.taskOn ?? {}) } : { ...(lever.taskOff ?? {}) },
  }
}

export function buildLeverJobs(ids, reps) {
  const count = Number(reps)
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('reps 必须是 1-100 的整数')
  const jobs = []
  for (const id of ids) {
    const lever = leverById(id)
    if (!lever) throw new Error(`未知杠杆：${id}`)
    for (let seed = 1; seed <= count; seed += 1) {
      if (id === 'self-correction') {
        const base = SELF_CORRECTION_STRATEGIES
        const shift = (seed - 1) % base.length
        const strategies = [...base.slice(shift), ...base.slice(0, shift)]
        for (const strategy of strategies) jobs.push({ scenario: 'lever:self-correction', lever: id, driver: lever.driver, strategy, seed })
        continue
      }
      const strategies = seed % 2 === 0 ? ['legacy', 'next'] : ['next', 'legacy']
      for (const strategy of strategies) jobs.push({ scenario: `lever:${id}`, lever: id, driver: lever.driver, strategy, seed })
    }
  }
  return jobs
}
