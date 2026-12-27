// Supervise 工具：让助理在不绑定单一工作区的情况下，跨工作区发现正在执行的任务、审查完成质量并监督整改。

import { renderSupervisionScan } from '../core/assistant/supervision.ts'
import { scanSupervision } from './supervision-scan.ts'
import { reviewTarget, steerTarget } from './supervision-act.ts'

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) throw new Error('Supervise 只在助理模式下可用：先用 /assistant、-ast 或 geini assistant 进入助理模式')
  return state
}

export function createSuperviseTool() {
  return {
    name: 'Supervise',
    readOnly: false,
    description:
      'Cross-workspace supervision and quality review. Works even when the assistant was started without binding a workspace (--global or includeCwd:false). '
      + 'action="scan": discover workspaces (registered, previously used, or running in this process), list active/recent Route run tasks and sessions with quality verdicts (running/pass/suspect/fail) and handles. '
      + 'action="review": inspect one run_id (+ optional task_id), session_id, or workspace with quality signals, open todos, verification gate, git status/diff evidence, and optional deep independent read-only review (deep: true). '
      + 'action="steer": supervise a poor or unfinished submission. mode="auto" (default) injects remediation into a running worker/session inbox before its end_turn is accepted, or continues an already-settled own run via continueRun with concrete feedback; '
      + 'mode="message" only delivers the supervision message; mode="continue"/"retry" rerun an inactive own run; mode="dispatch" sends a supervised remediation worker into the target workspace (or pass goal+workspace to dispatch fresh work). '
      + 'Workers never receive this tool.',
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['scan', 'review', 'steer'],
          description: 'scan 跨工作区扫描（默认）；review 审查具体任务/会话/工作区；steer 下达监督整改',
        },
        workspace: { type: 'string', description: '目标工作区名称或目录路径（已注册名、已发现名称或存在的目录均可）' },
        run_id: { type: 'string', description: 'Route 运行 id（本助理看板或工作区磁盘上的运行记录）' },
        task_id: { type: 'string', description: '运行内的任务 id；run_id 下不填时自动挑选质量不达标/存疑的任务' },
        session_id: { type: 'string', description: '工作区的本地会话 id（与 run_id 二选一；可用 workspace 缩小范围）' },
        mode: {
          type: 'string',
          enum: ['auto', 'continue', 'retry', 'dispatch', 'message'],
          description: 'steer 方式：auto 自动选通道；continue 续做整改；retry 全新重试；dispatch 派新整改 Agent；message 只投递监督消息',
        },
        note: { type: 'string', description: '监督补充说明或用户转达的意见（可写 message 代替）' },
        message: { type: 'string', description: '同 note：要传达给执行方的意见' },
        issues: { type: 'array', items: { type: 'string' }, description: '具体指出的质量/完成问题清单，会合并进整改要求' },
        goal: { type: 'string', description: 'mode="dispatch" 且无 run_id 时的新任务目标（此时通常还要给 workspace 与 acceptance）' },
        acceptance: { type: 'string', description: '整改任务的验收标准；默认沿用原任务验收标准' },
        deep: { type: 'boolean', description: 'true 时先派一个只读（plan 模式）复审 Agent 核对真实文件与 diff，再据其结论给监督意见' },
        include_all: { type: 'boolean', description: 'scan 时列出已注册工作区及更多近期历史记录（默认聚焦活跃与近期提交）' },
        limit: { type: 'number', description: 'scan 最多展示的任务/会话条目数（默认 30）' },
      },
      required: [],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const action = String(input?.action || 'scan').trim()
      if (action === 'review') return reviewTarget(state, input)
      if (action === 'steer') {
        const text = await steerTarget(state, input)
        await state.agent?.logLedger?.('assistant_supervise_steer', {
          mode: input?.mode || 'auto',
          runId: input?.run_id || '',
          taskId: input?.task_id || '',
          sessionId: input?.session_id || '',
          workspace: input?.workspace || '',
        })
        return text
      }
      if (action !== 'scan') throw new Error(`不支持的 Supervise action "${action}"：可选 scan / review / steer`)
      const limit = Math.max(1, Math.min(80, Number(input?.limit) || 30))
      const scan = await scanSupervision(state, {
        workspace: input?.workspace,
        sessionId: input?.session_id,
        includeAll: input?.include_all === true,
        itemLimit: limit,
      })
      return renderSupervisionScan(scan, { limit })
    },
  }
}
