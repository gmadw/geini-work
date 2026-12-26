// Sop 工具：让 Router 发现、查看并执行 .geini/sops 下的声明式流程模板。
// run 走 sop-runner（逐阶段派发 + gate 闸门 + 运行记录），不是新执行引擎。

import { loadSop, listSops } from './sop-store.ts'
import { runSop } from './sop-runner.ts'

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) {
    throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
  }
  return state
}

export function createSopTool() {
  return {
    name: 'Sop',
    readOnly: false,
    description:
      'Run declarative SOP stage templates stored in .geini/sops/<name>.json (or .geini/sops/<name>/sop.json), with ~/.geini/sops as global fallback. '
      + 'An SOP is a linear list of stages, each with goal, acceptance, optional agent/project/model/worktree/read_only/constraints/files/timeout_ms/retries and an optional gate. '
      + 'Stages run one by one through the same dispatch engine as Route; each stage receives the previous stage result and handoff. '
      + 'gate: "verify" runs the Verify tool against the stage acceptance after it completes and blocks unless the overall verdict is pass; '
      + 'gate: "approve" asks the user y/n after the stage completes (non-interactive hosts answer no, so the run stops and remaining stages are skipped). '
      + 'Every run writes a record to .geini/sops/runs/<runId>.json and ledger events sop_start / sop_stage / sop_end. '
      + 'actions: list (templates and their validity), show (one template in full), run (execute; requires name, optional input appended to every stage context and title).',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'show', 'run'], description: 'list 列出模板；show 展开模板细节；run 执行模板' },
        name: { type: 'string', description: 'SOP 名称：.geini/sops/<name>.json 或 .geini/sops/<name>/sop.json 的 name；run / show 必填' },
        input: { type: 'string', description: 'run 时的补充说明：并入每个阶段的 context（例如这次的目标范围、分支或额外约束）' },
        title: { type: 'string', description: 'run 时运行记录的标题（默认 "SOP <name>"）' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const action = String(input?.action ?? 'list').trim().toLowerCase()
      if (action === 'list') {
        const sops = await listSops(state.agent.cwd)
        if (!sops.length) {
          return '还没有 SOP 模板。在 .geini/sops/<name>.json 写一份：{ "name": "...", "description": "...", "stages": [{ "id": "scout", "goal": "...", "acceptance": "...", "gate": "verify" }] }（阶段固定按顺序串行，gate 只能是 verify 或 approve）'
        }
        const lines = [`## SOP 模板（${sops.length}）`]
        for (const item of sops) {
          const where = `${item.scope === 'user' ? '~/.geini' : '.geini'}/sops`
          if (item.error) lines.push(`- ${item.name} [${where}] 模板有误：${item.error}`)
          else lines.push(`- ${item.name} [${where}] ${item.stages} 个阶段${item.description ? ` — ${item.description}` : ''}`)
        }
        lines.push('用 Sop action="show" name="…" 看阶段与闸门；Sop action="run" name="…" 执行。')
        return lines.join('\n')
      }
      const name = String(input?.name ?? '').trim()
      if (!name) throw new Error(`Sop action="${action}" 需要 name（先用 Sop action="list" 看有哪些模板）`)
      if (action === 'show') {
        const loaded = await loadSop(state.agent.cwd, name)
        const lines = [`SOP「${loaded.sop.name}」${loaded.sop.description ? ` — ${loaded.sop.description}` : ''}（${loaded.path}）`]
        loaded.sop.stages.forEach((stage, index) => {
          const extras = [stage.agent && `agent=${stage.agent}`, stage.project && `project=${stage.project}`, stage.readOnly && 'read_only', stage.worktree && 'worktree', stage.gate && `gate=${stage.gate}`]
            .filter(Boolean)
            .join(' · ')
          lines.push(`${index + 1}. [${stage.id}] ${stage.goal}`)
          lines.push(`   验收：${stage.acceptance}${extras ? `（${extras}）` : ''}`)
        })
        return lines.join('\n')
      }
      if (action === 'run') {
        const record = await runSop(state, { name, input: input?.input, title: input?.title }, { ctx })
        return record.report
      }
      throw new Error(`Sop 的 action 只能是 list / show / run，收到 "${input?.action}"`)
    },
  }
}