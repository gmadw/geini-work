// AI生成
export const LEVER_DEFINITIONS = Object.freeze([
  { id: 'aci-edit-feedback', label: 'Edit 失配反馈', driver: 'agent', on: { aciEditFeedback: true }, off: { aciEditFeedback: false } },
  { id: 'aci-strict-edit', label: 'Edit 未读防呆', driver: 'agent', on: { aciStrictEdit: true }, off: { aciStrictEdit: false } },
  { id: 'aci-static-diagnostics', label: '编辑后静态诊断', driver: 'agent', on: { aciStaticDiagnostics: true }, off: { aciStaticDiagnostics: false } },
  { id: 'symbol-tools', label: '内置符号导航', driver: 'agent', on: { symbolTools: true }, off: { symbolTools: false } },
  { id: 'lessons-online', label: '错误经验在线回灌', driver: 'agent', on: { lessonsOnline: true }, off: { lessonsOnline: false } },
  { id: 'summarizer-model', label: '摘要模型卸载', driver: 'agent', roleModel: true, on: { summarizerModel: '$ROLE' }, off: { summarizerModel: '' } },
  { id: 'verify-strict', label: '干净上下文严格整改', driver: 'strict-run', on: { verifyStrict: true }, off: { verifyStrict: false } },
  { id: 'handoff-audit', label: 'handoff 机器核验', driver: 'route', on: { handoffAudit: true }, off: { handoffAudit: false } },
  { id: 'compute-policy', label: '过程信号思考升档', driver: 'agent', on: { computePolicy: true, computePolicyInitial: 'low' }, off: { computePolicy: false } },
  { id: 'aspect-verifiers', label: '多面独立验证器', driver: 'verify', on: { aspectVerifiers: true }, off: { aspectVerifiers: false } },
  { id: 'verifier-model', label: '独立 critic 模型', driver: 'verify', roleModel: true, on: { verifierModel: '$ROLE', aspectVerifiers: true }, off: { verifierModel: '', aspectVerifiers: true } },
  { id: 'best-of-n', label: 'worktree Best-of-N', driver: 'route', on: {}, off: {}, taskOn: { bestOf: 2, worktree: true, worktreeAutoMerge: false }, taskOff: { bestOf: 0, worktree: true, worktreeAutoMerge: false } },
])

export function leverById(id) {
  return LEVER_DEFINITIONS.find(lever => lever.id === id) ?? null
}

export function parseLeverSelection(raw) {
  if (!raw || raw === 'all') return LEVER_DEFINITIONS.map(lever => lever.id)
  const ids = String(raw).split(',').map(id => id.trim()).filter(Boolean)
  const unknown = ids.filter(id => !leverById(id))
  if (unknown.length) throw new Error(`未知杠杆：${unknown.join('、')}；用 --list-levers 查看可选值`)
  return [...new Set(ids)]
}

export function resolveLeverConfig(id, strategy, { roleModel = 'phase3-role-model' } = {}) {
  const lever = leverById(id)
  if (!lever) throw new Error(`未知杠杆：${id}`)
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
    for (let seed = 1; seed <= count; seed += 1) {
      const strategies = seed % 2 === 0 ? ['legacy', 'next'] : ['next', 'legacy']
      for (const strategy of strategies) jobs.push({ scenario: `lever:${id}`, lever: id, driver: lever.driver, strategy, seed })
    }
  }
  return jobs
}
