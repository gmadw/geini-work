// Sop 工具：让 Router 发现、查看、执行并续做 .geini/sops 下的声明式流程模板。
// run 默认走统一 RunBoard 持久运行（sop-board）；resume 按阶段 inputHash 复用已完成阶段、
// 重发持久审批票据或续跑未完成/中断阶段（中断阶段必须显式 continue: true）。

import { loadSop, listSops } from './sop-store.ts'
import { resumeSop, runSop } from './sop-runner.ts'

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) {
    throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
  }
  return state
}

function stageExtras(stage) {
  return [
    stage.agent && `agent=${stage.agent}`,
    stage.project && `project=${stage.project}`,
    stage.readOnly && 'read_only',
    stage.worktree && 'worktree',
    stage.gate && `gate=${stage.gate}`,
    stage.dependsOn?.length ? `depends_on=${stage.dependsOn.join(',')}` : '',
    stage.when ? `when=${JSON.stringify(stage.when)}` : '',
  ].filter(Boolean).join(' · ')
}

export function createSopTool() {
  return {
    name: 'Sop',
    readOnly: false,
    description:
      'Run and resume declarative SOP stage templates stored in .geini/sops/<name>.json (or .geini/sops/<name>/sop.json), with ~/.geini/sops as global fallback. '
      + 'Each stage has goal, acceptance, optional agent/project/model/worktree/read_only/parallel/constraints/files/timeout_ms/retries, optional depends_on (omit for v1 linear chain; [] = root), '
      + 'optional when ({ on: "success"|"failure"|"always", stages: { "<id>": { status?, gate? } } }, deterministic enum conditions only) and optional gate. '
      + 'Stages run on the unified RunBoard as a persistent Run: status transitions are saved to assistant/runs and visible via /api/assistant/runs; '
      + 'gate "verify" runs the Verify tool after the stage and blocks unless verdict is pass; gate "approve" persists an approval ticket and asks the user (unattended/no-ask hosts reject it). '
      + 'Every run writes a record to .geini/sops/runs/<runId>.json and ledger events sop_start / sop_stage / sop_end with the board run id. '
      + 'actions: list (templates and their validity), show (one template in full), run (execute; requires name, optional input appended to every stage context and title), '
      + 'resume (continue an unfinished/interrupted SOP run by run_id: completed stages are reused only when their inputHash still matches and artifacts are readable; '
      + 'interrupted stages require continue: true explicitly; optional from_stage re-runs that stage and invalidates its downstream handoffs).',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'show', 'run', 'resume'], description: 'list 列出模板；show 展开模板细节；run 执行模板；resume 续做已有 SOP 运行' },
        name: { type: 'string', description: 'SOP 名称：.geini/sops/<name>.json 或 .geini/sops/<name>/sop.json 的 name；run / show 必填' },
        run_id: { type: 'string', description: 'resume 必填：SOP 运行 id（来自运行报告或看板 /api/assistant/runs 的 run id）' },
        input: { type: 'string', description: 'run 时的补充说明：并入每个阶段的 context（例如这次的目标范围、分支或额外约束）；resume 时省略则沿用原运行输入' },
        title: { type: 'string', description: 'run / resume 时运行记录的标题（默认 "SOP <name>"）' },
        continue: { type: 'boolean', description: 'resume 时的显式中断确认：运行里有 interrupted 阶段时必须传 true 才会重跑它们（不会自动重放）' },
        from_stage: { type: 'string', description: 'resume 时指定从某阶段重跑：该阶段及其全部下游的旧结论与 handoff 作废重算' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const action = String(input?.action ?? 'list').trim().toLowerCase()
      if (action === 'list') {
        const sops = await listSops(state.agent.cwd)
        if (!sops.length) {
          return '还没有 SOP 模板。在 .geini/sops/<name>.json 写一份：{ "name": "...", "description": "...", "stages": [{ "id": "scout", "goal": "...", "acceptance": "...", "gate": "verify" }] }（depends_on 省略时按声明顺序串行，gate 只能是 verify 或 approve）'
        }
        const lines = [`## SOP 模板（${sops.length}）`]
        for (const item of sops) {
          const where = `${item.scope === 'user' ? '~/.geini' : '.geini'}/sops`
          if (item.error) lines.push(`- ${item.name} [${where}] 模板有误：${item.error}`)
          else lines.push(`- ${item.name} [${where}] ${item.stages} 个阶段${item.description ? ` — ${item.description}` : ''}`)
        }
        lines.push('用 Sop action="show" name="…" 看阶段与闸门；Sop action="run" name="…" 执行；Sop action="resume" run_id="…" 续做未完成的运行。')
        return lines.join('\n')
      }
      if (action === 'resume') {
        const runId = String(input?.run_id ?? '').trim()
        if (!runId) throw new Error('Sop action="resume" 需要 run_id（来自运行报告或看板 /api/assistant/runs）')
        const record = await resumeSop(state, {
          runId,
          continue: input?.continue === true,
          fromStage: input?.from_stage,
          input: input?.input,
          title: input?.title,
        }, { ctx })
        return record.report
      }
      const name = String(input?.name ?? '').trim()
      if (!name) throw new Error(`Sop action="${action}" 需要 name（先用 Sop action="list" 看有哪些模板）`)
      if (action === 'show') {
        const loaded = await loadSop(state.agent.cwd, name)
        const lines = [`SOP「${loaded.sop.name}」${loaded.sop.description ? ` — ${loaded.sop.description}` : ''}（${loaded.path}）`]
        loaded.sop.stages.forEach((stage, index) => {
          const extras = stageExtras(stage)
          lines.push(`${index + 1}. [${stage.id}] ${stage.goal}`)
          lines.push(`   验收：${stage.acceptance}${extras ? `（${extras}）` : ''}`)
        })
        return lines.join('\n')
      }
      if (action === 'run') {
        const record = await runSop(state, { name, input: input?.input, title: input?.title }, { ctx })
        return record.report
      }
      throw new Error(`Sop 的 action 只能是 list / show / run / resume，收到 "${input?.action}"`)
    },
  }
}
