// F005 数据工具集：DataMap（数据地图）+ TableQuery（流式表格查询/聚合）+ OutputFetch（压缩结果分页）。

import { resolveWorkingMemory, WORKING_MEMORY_TIERS } from '../core/working-memory.ts'
import { createDataMapTool } from './data-map.ts'
import { createRetrievalGateway } from './retrieval-gateway.ts'
import { createTableQueryTool } from './tabular-query.ts'

function gatewayForContext(ctx) {
  const artifactsDir = ctx?.artifactsDir ?? null
  const knobs = ctx?.workingMemoryKnobs ?? resolveWorkingMemory(ctx?.config).knobs ?? WORKING_MEMORY_TIERS.standard
  if (!ctx) {
    return createRetrievalGateway({ artifactsDir, knobs })
  }
  if (!ctx.retrievalGateways) ctx.retrievalGateways = new Map()
  const key = `${artifactsDir ?? ''}|${knobs.toolOutputTokens}|${knobs.roundEvidenceTokens}`
  let gateway = ctx.retrievalGateways.get(key)
  if (!gateway) {
    gateway = createRetrievalGateway({ artifactsDir, knobs, logLedger: ctx.logLedger ?? null })
    ctx.retrievalGateways.set(key, gateway)
  }
  return gateway
}

export function createOutputFetchTool() {
  return {
    name: 'OutputFetch',
    readOnly: true,
    description:
      '按句柄分页读取被压缩网关压缩过的工具结果全文（句柄形如 o7，见工具结果末尾的 OutputFetch 提示）。不要重跑原命令。',
    input_schema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: '压缩结果末尾给出的输出句柄（形如 o7）' },
        offset: { type: 'number', description: '起始字符偏移（从 0 开始，默认 0）' },
        limit: { type: 'number', description: '本页最多读取的字符数（默认按档位单次预算换算）' },
      },
      required: ['handle'],
    },
    async run(input, ctx) {
      const handle = String(input?.handle ?? '')
      const gateway = gatewayForContext(ctx)
      const offset = Math.max(0, Math.floor(Number(input?.offset) || 0))
      const page = await gateway.readHandle(handle, { offset, limit: input?.limit })
      const contentChars = page.nextOffset !== null
        ? page.nextOffset - offset
        : Math.max(0, page.totalChars - Math.min(offset, page.totalChars))
      await ctx?.logLedger?.('gateway_output_fetch', {
        handle,
        offset,
        chars: contentChars,
        totalChars: page.totalChars,
      })
      return page.text
    },
  }
}

export const DATA_TOOLS = [createDataMapTool(), createTableQueryTool(), createOutputFetchTool()]
