import readline from 'node:readline'

const send = message => process.stdout.write(JSON.stringify(message) + '\n')

const tools = [
  {
    name: 'echo',
    description: 'Echo the given text back',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
]

const rl = readline.createInterface({ input: process.stdin })

rl.on('line', line => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }

  if (message.id === undefined) return

  const respond = result => send({ jsonrpc: '2.0', id: message.id, result })
  const fail = (code, text) => send({ jsonrpc: '2.0', id: message.id, error: { code, message: text } })

  switch (message.method) {
    case 'initialize':
      respond({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '0.0.1' },
      })
      break
    case 'tools/list':
      respond({ tools })
      break
    case 'tools/call': {
      const text = message.params?.arguments?.text ?? ''
      respond({ content: [{ type: 'text', text: `echo:${text}` }] })
      break
    }
    default:
      fail(-32601, `method not found: ${message.method}`)
  }
})