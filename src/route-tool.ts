// AI生成
// Route 工具：默认同步等待全部派发完成；run_in_background=true 时交给会话级 RunBoard 后台执行并立即返回 run_id。

import { currentProjectName, prepareDispatch } from './assistant-dispatch.ts'

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) {
    throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
  }
  return state
}

function deriveRoutePrecheck(schema: any) {
  return {
    ...schema,
    properties: {
      ...schema.properties,
      tasks: {
        ...schema.properties.tasks,
        // 运行时 normalizeTasks 允许缺 acceptance（buildTaskBrief 指导 Worker 先补可验证条件）或只给 prompt 别名；
        // 这些计划层缺口必须交回运行时产出中文纠错反馈，不能被预检短路。input_schema.required 仅作提示层契约保留。
        items: { ...schema.properties.tasks.items, required: [] as string[] },
      },
    },
  }
}

export function createRouteTool() {
  const tool = {
    name: 'Route',
    readOnly: false,
    description:
      'Dispatch self-contained tasks to projects and sub-agents. Tasks that do not depend on each other run in parallel; depends_on chains results. Set run_in_background: true to run without blocking this turn and track/manage it on the workspace board, via Perceive or RouteManage. Each worker only sees its own brief plus relevant memory and runs with an isolated runtime for its project (including its own MCP clients), so every goal must be complete on its own. Optional agent (profile), model, timeout_ms, retries, fallback_agent, fallback_model, space, continues. Phase-2 collaboration: worktree: true isolates parallel writers into git worktrees (merge explicitly via RouteManage action="merge", or opt-in worktree_auto_merge); read_only/scout runs read-only scouts with hard read_roots cross-project read scope (never write to read_roots); handoff_from passes structured upstream changes/patterns/constraints/evidenceRefs plus patch.diff to downstream workers as untrusted evidence.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '这次派发的简短标题（显示在看板上）' },
        run_in_background: {
          type: 'boolean',
          description: 'true 时立即返回 run_id 在后台并行运行，不阻塞当前回合；进度与结果用 Perceive 或 RouteManage 查看，取消/重试/续做用 RouteManage。默认 false 同步等待。',
        },
        supervise: {
          type: 'boolean',
          description: 'true 时开启本次运行的自动质量监督闭环：初轮结束后对未完成、未完成待办或改了文件未验证的任务自动续做整改（轮数上限 assistantSupervisionMaxRounds，默认 2）。默认跟随配置 assistantSupervise（默认 false）。',
        },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'short id used by depends_on and in the timeline' },
              project: { type: 'string', description: 'registered/discovered project name or existing directory path; defaults to the current workspace when one is bound; in an unassigned session prefer direct Read/Glob/Grep, or omit it with read_only: true for delegated attachment reading' },
              agent: { type: 'string', description: 'registered agent profile name; defaults to the built-in worker' },
              model: { type: 'string', description: '模型登记表里的名称或模型 ID；覆盖画像与 Router 模型' },
              goal: { type: 'string', description: 'complete instructions; the worker has no memory of this conversation (prompt 字段也可作为别名；两者至少给一个非空值)' },
              context: { type: 'string', description: 'user intent, background and confirmed facts needed by this task' },
              acceptance: { type: 'string', description: 'verifiable completion conditions, tests or expected output' },
              constraints: { type: 'array', items: { type: 'string' }, description: 'scope boundaries, non-goals and safety constraints' },
              files: { type: 'array', items: { type: 'string' }, description: 'paths worth reading first' },
              notes: { type: 'string', description: 'extra context only this task needs' },
              depends_on: { type: 'array', items: { type: 'string' }, description: 'ids of tasks that must finish first' },
              space: {
                type: 'string',
                description: '事项名或 id：任务归到这件事下，执行 Agent 会拿到简报摘录（约定、待定问题、下一步）',
              },
              continues: {
                type: 'string',
                description: '上一次这件事的任务记录 id（或上次运行里的 recordId）：返工或续做时复用它的对话与结论',
              },
              timeout_ms: { type: 'number', description: '这个任务的执行超时毫秒数（覆盖 assistantWorkerTimeoutMs）' },
              retries: { type: 'number', description: '首次失败或超时后最多再试几次（默认 0，不自动重试）' },
              fallback_agent: { type: 'string', description: '重试时改用的画像名' },
              fallback_model: { type: 'string', description: '重试时改用的模型登记名或 ID' },
              worktree: {
                type: 'boolean',
                description: 'true 时宿主在该项目 .worktrees/ 下创建独立 git worktree 与分支执行（需 Git 仓库），Worker 只能写该 worktree；完成后改动提交到分支并生成补丁，用 RouteManage action="merge" 显式合并，默认不自动合并',
              },
              worktree_auto_merge: {
                type: 'boolean',
                description: '配合 worktree: true：任务成功完成后由宿主尝试合并回原分支；目标工作区有未提交改动或冲突时拒绝/中止并保留分支（默认 false，建议先评审再 merge）',
              },
              best_of: {
                type: 'number',
                description: '1-4（0 关闭）：并行生成 N 个独立 worktree 候选（N=1 也走 worktree 候选与验收选择），只选择真实验收命令通过且 diff 最小的候选；必须配合 worktree: true 和 acceptance 中的可执行命令，禁止自动合并',
              },
              read_only: {
                type: 'boolean',
                description: '只读侦察（scout）角色：强制 plan 模式、只放行 readOnly 工具并在工具层拦截非只读调用；适合跨项目只读分析实现供其它项目借鉴。未指定项目会话优先直接用 Read 读附件；确需派发时只读任务可省略 project 读取本会话 .geini/uploads',
              },
              read_roots: {
                type: 'array',
                items: { type: 'string' },
                description: '额外允许只读引用的已注册项目名或目录路径：Read/Grep/Glob 可读，Write/Edit 绝不放行写入这些目录（跨项目写入默认拒绝）',
              },
              handoff_from: {
                type: 'array',
                items: { type: 'string' },
                description: '显式引用的上游交接：本次派发的任务 id（自动并入 depends_on 等待完成）或历史交接 id（task_id/recordId）/ handoff.json / 目录路径；下游简报只注入提炼后的交接摘要与补丁文件引用',
              },
              collect_patch: {
                type: 'boolean',
                description: '非 worktree 共享目录任务也采集相对启动 HEAD 的 git diff 补丁（默认 false；共享目录补丁可能混入并发任务改动，简报会标注提醒审阅）',
              },
            },
            required: ['goal', 'acceptance'],
          },
        },
      },
      required: ['tasks'],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const background = input?.run_in_background === true
      const prepared = await prepareDispatch(state, input, { checkRepeats: !background })
      const board = state.runs
      if (!board) {
        const { runDispatch } = await import('./assistant-dispatch.ts')
        return (await runDispatch(state, prepared, { ctx })).report
      }
      await board.ready
      const { run, done } = await board.start(prepared, {
        state,
        ctx,
        background,
        action: 'route',
        title: String(input?.title ?? '').trim(),
      })
      if (background) {
        const projects = [...new Set(run.tasks.map(task => task.project))].join('、')
        await state.agent.logLedger?.('route_background_start', { runId: run.id, tasks: run.tasks.map(task => task.id), projects })
        return [
          `已在后台派发 ${run.tasks.length} 个任务（涉及工作区：${projects}），run_id: ${run.id}`,
          '当前回合无需阻塞等待，也不要连续轮询：你可以继续处理其它独立工作或直接汇报已派发。进展与结果会自动出现在看板和后续 Perceive / 状态块里。',
          `查看详情：RouteManage action="status" run_id="${run.id}"；取消：action="cancel"；完成后返工或续做：action="retry" / action="continue"（传 run_id，可选 task_id）${run.tasks.some(item => item.spec?.worktree) ? `；合并 worktree 分支：action="merge" run_id="${run.id}"` : ''}。`,
        ].join('\n')
      }
      return (await done).report
    },
  }
  return { ...tool, inputPrecheckSchema: deriveRoutePrecheck(tool.input_schema) }
}

export { currentProjectName }
