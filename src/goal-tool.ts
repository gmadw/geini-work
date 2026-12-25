// 目标工具：模型可以创建目标、读目标、提议终态。它**不能**自己结算——
// complete / blocked / paused 都只是"提议"，由宿主在轮末按完成闸门的结果迁移状态。

import { GOAL_STATUSES, MODEL_PROPOSABLE, goalSummary } from '../core/goal.ts'

function renderGoal(goal, { applied = false, reason = 'ok', note = '' }: any = {}) {
  if (!goal) return '（当前没有目标）'
  const lines = [goalSummary(goal)]
  if (goal.proposal) {
    lines.push(`待宿主结算的提议：${goal.proposal.status}（第 ${goal.revision} 版）`)
  }
  lines.push(`revision=${goal.revision}（下一次 update 带上它，过期写入会被拒绝，不会覆盖别人的修改）`)
  if (applied) lines.push('写入已生效。')
  else if (reason === 'stale') lines.push('写入未生效：revision 已过期，先 get 再改。')
  else if (reason === 'host_only') lines.push('写入未生效：active / budget_limited / usage_limited 只能由宿主迁移。')
  else if (reason === 'terminal') lines.push('写入未生效：目标已经 complete，终局不可恢复。')
  else if (String(reason).startsWith('goal_')) {
    lines.push(`写入未生效：目标当前是 ${String(reason).slice(5)}，需要宿主恢复（/goal resume）或清理（/goal clear）后再改。`)
  }
  if (note) lines.push(note)
  return lines.join('\n')
}

export function createGoalTool() {
  return {
    name: 'Goal',
    // 只动会话内的元数据，不动工作区：plan 模式也能用，不触发权限确认。
    readOnly: true,
    description:
      '一个会话最多一个长期目标。action=create 建立目标（objective 必须可验收，可给 maxTurns / maxTokens 预算）；'
      + 'action=get 读取持久真相；action=update 只能**提议** complete / blocked / paused 或写 note——'
      + '宿主在轮末按验证证据结算，模型不能自己把目标标成完成。每次 update 带上 revision。',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'get', 'update'], description: '要做的操作' },
        objective: { type: 'string', description: 'create 时的目标，写成可验收的一句话或清单' },
        maxTurns: { type: 'number', description: 'create 时的轮次预算（0 表示不限）' },
        maxTokens: { type: 'number', description: 'create 时的 token 预算（0 表示不限）' },
        status: {
          type: 'string',
          enum: [...MODEL_PROPOSABLE],
          description: 'update 时提议的状态：complete / blocked / paused',
        },
        note: { type: 'string', description: '进度备注或阻塞原因，写给之后接手的人看' },
        revision: { type: 'number', description: 'update 时必带的决策 epoch；与当前不一致就整条拒绝' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const store = ctx?.goal
      if (!store || typeof store.get !== 'function') {
        throw new Error('当前上下文没有目标存储：Goal 只能由主 Agent 使用')
      }
      const action = String(input?.action ?? '').trim()
      if (action === 'get') return renderGoal(store.get())
      if (action === 'create') {
        const { goal, created, reason } = store.create({
          objective: input?.objective,
          maxTurns: input?.maxTurns,
          maxTokens: input?.maxTokens,
        })
        return renderGoal(goal, {
          applied: created,
          reason: created ? 'ok' : 'exists',
          note: created ? '' : `已有一个目标（${reason}），一个会话只能有一个；要换目标先让宿主清理。`,
        })
      }
      if (action === 'update') {
        const outcome = store.propose({
          status: input?.status,
          note: input?.note,
          revision: input?.revision,
        })
        return renderGoal(outcome.goal, { applied: outcome.applied, reason: outcome.reason })
      }
      throw new Error(`未知的 Goal action "${action}"（可用：create / get / update；状态可用：${GOAL_STATUSES.join(' / ')}）`)
    },
  }
}
