// 记忆图谱：读写 ~/.geini/memory-mcp.jsonl（与 MCP server-memory 同格式），增删查实体、关系与 observation。
// 默认路径跟随 memory-mirror；可用 MEMORY_FILE_PATH 覆盖。读工具只读放行，写工具按写操作确认。

import { startServer, defineTool, defineResource } from './_lib/server.mjs'
import { APP_VERSION } from '../src/version.ts'
import { MemoryGraphStore, resolveMemoryFile } from './_lib/memory-store.mjs'

const MAX_QUERY = 2048
const KNOWLEDGE_GRAPH_URI = 'memory://knowledge-graph'
const store = new MemoryGraphStore(resolveMemoryFile())

const json = (value, structured = value) => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  structuredContent: structured,
})

const messageResult = message => ({
  content: [{ type: 'text', text: message }],
  structuredContent: { success: true, message },
})

// 与官方 server-memory 一致：写工具成功返回即通知订阅者，重复写入也会触发刷新。
function notifyUpdated(context) {
  context?.notifyResourceUpdated?.(KNOWLEDGE_GRAPH_URI)
}

function arrayArg(args, key) {
  if (!Array.isArray(args?.[key])) throw new Error(`参数 "${key}" 必须是数组`)
  return args[key]
}

function queryText(args) {
  if (typeof args?.query !== 'string') throw new Error('参数 "query" 必须是字符串')
  if (args.query.length > MAX_QUERY) throw new Error(`参数 "query" 过长（${args.query.length} > ${MAX_QUERY} 字符）`)
  return args.query
}

const entitySchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '实体名称（唯一）' },
    entityType: { type: 'string', description: '实体类型，如 project、tool、convention' },
    observations: { type: 'array', items: { type: 'string' }, description: '与该实体关联的事实或观察' },
  },
  required: ['name', 'entityType', 'observations'],
}

const relationSchema = {
  type: 'object',
  properties: {
    from: { type: 'string', description: '关系起点实体名' },
    to: { type: 'string', description: '关系终点实体名' },
    relationType: { type: 'string', description: '关系类型，用主动语态，如 uses、depends_on' },
  },
  required: ['from', 'to', 'relationType'],
}

const entityOutputSchema = { ...entitySchema, additionalProperties: false }
const relationOutputSchema = { ...relationSchema, additionalProperties: false }

const graphOutputSchema = {
  type: 'object',
  properties: {
    entities: { type: 'array', items: entityOutputSchema },
    relations: { type: 'array', items: relationOutputSchema },
  },
  required: ['entities', 'relations'],
  additionalProperties: false,
}

const successOutputSchema = {
  type: 'object',
  properties: {
    success: { type: 'boolean' },
    message: { type: 'string' },
  },
  required: ['success', 'message'],
  additionalProperties: false,
}

const createEntitiesOutputSchema = {
  type: 'object',
  properties: {
    entities: { type: 'array', items: entityOutputSchema },
    skipped: { type: 'array', items: { type: 'string' } },
  },
  required: ['entities'],
  additionalProperties: false,
}

const createRelationsOutputSchema = {
  type: 'object',
  properties: {
    relations: { type: 'array', items: relationOutputSchema },
  },
  required: ['relations'],
  additionalProperties: false,
}

const addObservationsOutputSchema = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          entityName: { type: 'string' },
          addedObservations: { type: 'array', items: { type: 'string' } },
        },
        required: ['entityName', 'addedObservations'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
}

const writeAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const deleteAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const tools = [
  defineTool({
    name: 'create_entities',
    title: 'Create Entities',
    description: '创建新实体。名称已存在或同一批里重复的实体会被跳过，不会追加 observation；返回实际创建的实体。',
    inputSchema: { type: 'object', properties: { entities: { type: 'array', items: entitySchema } }, required: ['entities'] },
    outputSchema: createEntitiesOutputSchema,
    readOnly: false,
    annotations: writeAnnotations,
    run: async (args, context) => {
      const requested = arrayArg(args, 'entities')
      const created = await store.createEntities(requested)
      notifyUpdated(context)
      const remaining = new Map()
      for (const entity of created) remaining.set(entity.name, (remaining.get(entity.name) ?? 0) + 1)
      const skipped = []
      for (const entity of requested) {
        const left = remaining.get(entity?.name) ?? 0
        if (left > 0) remaining.set(entity.name, left - 1)
        else skipped.push(String(entity?.name ?? ''))
      }
      const blocks = [{ type: 'text', text: JSON.stringify(created, null, 2) }]
      if (skipped.length) {
        blocks.push({ type: 'text', text: `已跳过 ${skipped.length} 个已存在或重复的实体：${skipped.join(', ')}（未追加 observations）` })
      }
      return {
        content: blocks,
        structuredContent: skipped.length ? { entities: created, skipped } : { entities: created },
      }
    },
  }),

  defineTool({
    name: 'create_relations',
    title: 'Create Relations',
    description: '创建实体之间的关系。两端实体必须已经存在；重复的关系会跳过，返回实际创建的关系。',
    inputSchema: { type: 'object', properties: { relations: { type: 'array', items: relationSchema } }, required: ['relations'] },
    outputSchema: createRelationsOutputSchema,
    readOnly: false,
    annotations: writeAnnotations,
    run: async (args, context) => {
      const created = await store.createRelations(arrayArg(args, 'relations'))
      notifyUpdated(context)
      return json(created, { relations: created })
    },
  }),

  defineTool({
    name: 'add_observations',
    title: 'Add Observations',
    description: '向已存在的实体追加 observation。重复内容会跳过，返回每条实际新增的内容。',
    inputSchema: {
      type: 'object',
      properties: {
        observations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityName: { type: 'string', description: '目标实体名' },
              contents: { type: 'array', items: { type: 'string' }, description: '要追加的 observation' },
            },
            required: ['entityName', 'contents'],
          },
        },
      },
      required: ['observations'],
    },
    outputSchema: addObservationsOutputSchema,
    readOnly: false,
    annotations: writeAnnotations,
    run: async (args, context) => {
      const results = await store.addObservations(arrayArg(args, 'observations'))
      notifyUpdated(context)
      return json(results, { results })
    },
  }),

  defineTool({
    name: 'delete_entities',
    title: 'Delete Entities',
    description: '删除实体及其关联的所有关系。返回实际删除与未找到的实体名。',
    inputSchema: {
      type: 'object',
      properties: { entityNames: { type: 'array', items: { type: 'string' }, description: '要删除的实体名' } },
      required: ['entityNames'],
    },
    outputSchema: successOutputSchema,
    readOnly: false,
    annotations: deleteAnnotations,
    run: async (args, context) => {
      const { deleted, notFound } = await store.deleteEntities(arrayArg(args, 'entityNames'))
      notifyUpdated(context)
      const tail = notFound.length ? `；未找到：${notFound.join(', ')}` : ''
      return messageResult(`已删除 ${deleted.length} 个实体${tail}`)
    },
  }),

  defineTool({
    name: 'delete_observations',
    title: 'Delete Observations',
    description: '从实体中删除指定的 observation。返回删除条数与未找到的实体。',
    inputSchema: {
      type: 'object',
      properties: {
        deletions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityName: { type: 'string', description: '目标实体名' },
              observations: { type: 'array', items: { type: 'string' }, description: '要删除的 observation' },
            },
            required: ['entityName', 'observations'],
          },
        },
      },
      required: ['deletions'],
    },
    outputSchema: successOutputSchema,
    readOnly: false,
    annotations: deleteAnnotations,
    run: async (args, context) => {
      const { deletedCount, missingEntities } = await store.deleteObservations(arrayArg(args, 'deletions'))
      notifyUpdated(context)
      const tail = missingEntities.length ? `；未找到实体：${missingEntities.join(', ')}` : ''
      return messageResult(`已删除 ${deletedCount} 条 observation${tail}`)
    },
  }),

  defineTool({
    name: 'delete_relations',
    title: 'Delete Relations',
    description: '删除指定的实体关系（按 from / to / relationType 精确匹配）。返回删除个数。',
    inputSchema: { type: 'object', properties: { relations: { type: 'array', items: relationSchema } }, required: ['relations'] },
    outputSchema: successOutputSchema,
    readOnly: false,
    annotations: deleteAnnotations,
    run: async (args, context) => {
      const { deletedCount } = await store.deleteRelations(arrayArg(args, 'relations'))
      notifyUpdated(context)
      return messageResult(`已删除 ${deletedCount} 个关系`)
    },
  }),

  defineTool({
    name: 'read_graph',
    title: 'Read Graph',
    description: '读取完整记忆图谱（所有实体与关系）。',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: graphOutputSchema,
    annotations: readAnnotations,
    run: async () => json(await store.readGraph()),
  }),

  defineTool({
    name: 'search_nodes',
    title: 'Search Nodes',
    description: '按名称、类型或 observation 全文检索实体（不区分大小写），并带出任一端命中的关系。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', maxLength: MAX_QUERY, description: '检索关键词；空字符串返回全部' } },
      required: ['query'],
    },
    outputSchema: graphOutputSchema,
    annotations: readAnnotations,
    run: async args => json(await store.searchNodes(queryText(args))),
  }),

  defineTool({
    name: 'open_nodes',
    title: 'Open Nodes',
    description: '按实体名打开节点，并带出与这些节点相连的关系。',
    inputSchema: {
      type: 'object',
      properties: { names: { type: 'array', items: { type: 'string' }, description: '要打开的实体名' } },
      required: ['names'],
    },
    outputSchema: graphOutputSchema,
    annotations: readAnnotations,
    run: async args => json(await store.openNodes(arrayArg(args, 'names'))),
  }),
]

const resources = [
  defineResource({
    uri: KNOWLEDGE_GRAPH_URI,
    name: 'knowledge-graph',
    title: 'Knowledge Graph',
    description: '完整记忆图谱（所有实体与关系）的 JSON',
    mimeType: 'application/json',
    subscribable: true,
    read: async () => store.readGraph(),
  }),
]

startServer({ name: 'memory', version: APP_VERSION || '0.0.0', tools, resources })