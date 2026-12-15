export function createTaskTool() {
  return {
    name: 'Task',
    readOnly: false,
    description:
      'Delegate a self-contained subtask to a child agent. It has no memory of this conversation, cannot ask the user, and cannot delegate further. '
      + 'Several Task calls in the same turn run in parallel (bounded); use them for independent research, independent data analysis, or independent edits that do not depend on each other. '
      + 'Write prompts that state the goal, scope, known facts/paths, constraints, and the exact result you need (conclusion plus evidence). '
      + 'role=worker（默认）可写；role=explore 与 role=verifier 只有只读工具且固定 plan 模式：并行搜索/分析用 explore，独立复核用 verifier。'
      + 'append=true 时不再新建子代理，而是把 prompt 追加给同名子代理继续做（它记得上一轮）。'
      + 'run_in_background=true 立即返回后台句柄（bg-N + run_id），子代理继续运行，完成后宿主把结果自动注入本会话；'
      + '用 Wait 等待句柄，或用 TaskManage 查看状态/取消。'
      + 'agent 可引用 assistant.json 里的画像（工具/提示/模型），model 可指定模型登记表里的名称或模型 ID；'
      + 'timeout_ms 设置单个子代理的独立超时。',
    input_schema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'Short label for the subtask, shown in progress output; also the handle for append',
        },
        prompt: {
          type: 'string',
          description: 'Complete instructions for the child agent; it has no memory of this conversation',
        },
        role: {
          type: 'string',
          enum: ['worker', 'explore', 'verifier'],
          description: 'worker 可写；explore / verifier 只读（去掉了写工具，强制 plan 模式）',
        },
        append: {
          type: 'boolean',
          description: '为 true 时把 prompt 追加给已存在的同名子代理，而不是新建一个',
        },
        run_in_background: {
          type: 'boolean',
          description: '为 true 时立即返回后台句柄（bg-N + run_id），完成后结果自动注入本会话',
        },
        timeout_ms: {
          type: 'number',
          description: '单个子代理的超时毫秒数（0 表示用配置 subagentTimeoutMs，未配置则不限制）',
        },
        agent: {
          type: 'string',
          description: 'assistant.json 里的画像名：复用它的工具清单、提示与 model',
        },
        model: {
          type: 'string',
          description: '模型登记表里的名称或模型 ID（覆盖画像与父会话模型）',
        },
      },
      required: ['description', 'prompt'],
    },
    run: async (input, ctx) => {
      if (typeof ctx.spawnSubAgent !== 'function') {
        throw new Error('sub-agents are not available in this context')
      }
      return ctx.spawnSubAgent({
        description: input.description,
        prompt: input.prompt,
        role: input.role,
        append: input.append === true,
        background: input.run_in_background === true,
        timeoutMs: input.timeout_ms,
        agent: input.agent,
        model: input.model,
      })
    },
  }
}

export function createTaskManageTool() {
  return {
    name: 'TaskManage',
    readOnly: true,
    description:
      'Inspect or cancel sub-agents started with Task. action=list shows running and recent runs with run_id/description/status; '
      + 'action=status takes run_id, description or background handle (bg-N); action=cancel aborts a running sub-agent or background job.',
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'status', 'cancel'],
          description: '默认 list',
        },
        id: {
          type: 'string',
          description: 'run_id、description 或后台句柄（bg-N）',
        },
      },
      required: [],
    },
    run: async (input, ctx) => {
      if (typeof ctx.manageSubagents !== 'function') {
        throw new Error('TaskManage 只在当前 Agent 的会话里可用')
      }
      return ctx.manageSubagents({ action: input?.action ?? 'list', id: input?.id })
    },
  }
}
