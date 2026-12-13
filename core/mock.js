
export const BUILTIN_SCENARIO = [
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Checking the workspace first.' },
      { type: 'tool_use', id: 'tu_1', name: 'Glob', input: { pattern: '**/*' } },
    ],
  },
  {
    role: 'assistant',
    content: [
      { type: 'tool_use', id: 'tu_2', name: 'Grep', input: { pattern: 'export', path: '.' } },
    ],
  },
  {
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: 'Offline run complete: Glob and Grep both returned tool results.',
      },
    ],
  },
]

function chunkText(text, size) {
  if (text.length <= size) return [text]
  const chunks = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

export function createMockBackend(initialScenario) {
  let index = 0
  let scenario = initialScenario ?? BUILTIN_SCENARIO

  const next = config => {
    if (index >= scenario.length) {
      return {
        id: 'msg_mock_end',
        role: 'assistant',
        model: config.model,
        content: [{ type: 'text', text: '(mock scenario exhausted)' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 0, output_tokens: 0 },
        _mock: true,
      }
    }
    const turn = scenario[index++]
    const hasToolUse = turn.content.some(block => block.type === 'tool_use')
    return {
      ...turn,
      id: `msg_mock_${index}`,
      model: config.model,
      stop_reason: turn.stop_reason ?? (hasToolUse ? 'tool_use' : 'end_turn'),
      usage: { input_tokens: 10, output_tokens: 10 },
      _mock: true,
    }
  }

  return {
    setScenario(nextScenario) {
      scenario = nextScenario
      index = 0
    },
    async call(config) {
      return next(config)
    },
    async callStream(config, onDelta) {
      const message = next(config)
      for (const block of message.content) {
        if (block.type === 'text' && block.text) {
          for (const chunk of chunkText(block.text, 24)) onDelta?.({ type: 'text', text: chunk })
        } else if (block.type === 'tool_use') {
          onDelta?.({ type: 'tool_use', name: block.name, input: block.input })
        }
      }
      return message
    },
  }
}
