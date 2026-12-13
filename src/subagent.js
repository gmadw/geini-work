export function createTaskTool() {
  return {
    name: 'Task',
    readOnly: false,
    description:
      'Delegate a self-contained subtask to a child agent. Several Task calls in the same turn run in parallel. '
      + 'Use it for independent research or independent edits that do not depend on each other. '
      + 'role=worker（默认）可写；role=explore 与 role=verifier 只有只读工具且固定 plan 模式。'
      + 'append=true 时不再新建子代理，而是把 prompt 追加给同名子代理继续做（它记得上一轮）。',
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
      })
    },
  }
}