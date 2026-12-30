import readline from 'node:readline'

const send = message => process.stdout.write(JSON.stringify(message) + '\n')

const profileSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    age: { type: 'integer' },
    marker: { type: 'string' },
    credential: { type: 'string' },
  },
  required: ['name', 'age', 'marker', 'credential'],
  additionalProperties: false,
}

const tools = [
  {
    name: 'get_profile',
    description: 'Returns a structured profile with a secret-like credential field',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: profileSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'bad_schema',
    description: 'Declares strict outputSchema but returns wrong types and extra keys',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count'],
      additionalProperties: false,
    },
  },
  {
    name: 'missing_structured',
    description: 'Declares outputSchema but returns no structuredContent',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok'],
      additionalProperties: false,
    },
  },
  {
    name: 'ref_output',
    description: 'Uses local $ref, pattern, const and minItems/maxItems in outputSchema',
    inputSchema: {
      type: 'object',
      properties: { bad: { type: 'boolean' } },
      additionalProperties: false,
    },
    outputSchema: {
      $defs: {
        item: {
          type: 'object',
          properties: {
            id: { type: 'string', pattern: '^u_[0-9]+$' },
            tag: { const: 'active' },
          },
          required: ['id', 'tag'],
          additionalProperties: false,
        },
      },
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: { $ref: '#/$defs/item' },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'fail_upstream',
    description: 'Returns isError true and partial structuredContent that must not be published',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'huge_structured',
    description: 'Returns oversized structuredContent',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: { payload: { type: 'string' } },
      required: ['payload'],
      additionalProperties: false,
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

  if (message.method === 'initialize') {
    respond({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'output-schema-fixture', version: '1.0.0' },
    })
    return
  }
  if (message.method === 'tools/list') {
    respond({ tools })
    return
  }
  if (message.method === 'tools/call') {
    const name = message.params?.name
    const args = message.params?.arguments ?? {}
    if (name === 'get_profile') {
      respond({
        content: [{ type: 'text', text: 'profile loaded ok' }],
        structuredContent: {
          name: 'Ada',
          age: 36,
          marker: 'profile-marker-keep',
          credential: 'sk-abcdef1234567890abcdef1234567890',
        },
      })
      return
    }
    if (name === 'bad_schema') {
      respond({
        content: [{ type: 'text', text: 'bad count body' }],
        structuredContent: { count: 'not-a-number', rogue: true },
      })
      return
    }
    if (name === 'missing_structured') {
      respond({ content: [{ type: 'text', text: 'no structured body' }] })
      return
    }
    if (name === 'ref_output') {
      const sc = args.bad === true
        ? { items: [{ id: 'invalid-id', tag: 'inactive' }] }
        : { items: [{ id: 'u_7', tag: 'active' }] }
      respond({ content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc })
      return
    }
    if (name === 'fail_upstream') {
      respond({
        isError: true,
        content: [{ type: 'text', text: 'upstream exploded' }],
        structuredContent: { partial: true },
      })
      return
    }
    if (name === 'huge_structured') {
      respond({
        content: [{ type: 'text', text: 'huge ok' }],
        structuredContent: { payload: 'z'.repeat(150_000) },
      })
      return
    }
  }
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } })
})
