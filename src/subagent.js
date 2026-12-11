export function createTaskTool() {
  return {
    name: 'Task',
    readOnly: false,
    description:
      'Delegate a self-contained subtask to a child agent. Several Task calls in the same turn run in parallel. The child sees the same working directory and the same tools except Task. Use it for independent research or independent edits that do not depend on each other.',
    input_schema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'Short label for the subtask, shown in progress output',
        },
        prompt: {
          type: 'string',
          description: 'Complete instructions for the child agent; it has no memory of this conversation',
        },
      },
      required: ['description', 'prompt'],
    },
    run: async (input, ctx) => {
      if (typeof ctx.spawnSubAgent !== 'function') {
        throw new Error('sub-agents are not available in this context')
      }
      return ctx.spawnSubAgent({ description: input.description, prompt: input.prompt })
    },
  }
}