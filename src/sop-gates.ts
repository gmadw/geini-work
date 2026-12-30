// SOP 阶段的 verify 闸门：复用 Verify 工具对阶段 acceptance 做独立验证。

import { createVerifyTool } from './verify.ts'

function overallOf(report) {
  return String(report ?? '').match(/^Verify：(\w+)/m)?.[1] ?? 'unknown'
}

// verify 闸门 fail-closed：只有总体结论明确是 pass 才放行；后端不可用、验证者越权污染都算未通过。
export async function verifyStage(ctx, stage, projectPath) {
  const cwd = projectPath || ctx?.cwd
  if (!cwd) return { overall: 'unknown', note: 'verify 闸门没有可验证的工作区目录' }
  try {
    const report = await createVerifyTool().run(
      { checks: [{ id: stage.id, claim: stage.acceptance, how: stage.goal, files: stage.files }], backend: 'auto' },
      { ...ctx, cwd },
    )
    const overall = overallOf(report)
    return { overall, note: overall === 'pass' ? '' : `verify 闸门结论 ${overall}`, report: String(report ?? '').slice(0, 2000) }
  } catch (error) {
    return { overall: 'unknown', note: `verify 闸门无法执行：${error.message}` }
  }
}
