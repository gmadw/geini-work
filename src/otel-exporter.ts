// AI生成
// 可选 OTel 导出（零第三方依赖）：把会话账本事件组装成 OTLP spans，POST 到 OTLP/HTTP JSON 端点或写本地 JSONL。
// 安全默认：默认关闭；只有 config.otel.enabled=true 或 GEINI_OTEL_ENABLED=1 显式开启才会创建导出器。
// 单独设置 OTEL_EXPORTER_OTLP_ENDPOINT 不会自动开启外发，避免环境里有端点变量就静默把遥测发出去。

import { randomBytes } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { buildOtlpTracesPayload, createOtelSpanTracker } from '../core/otel.ts'
import { projectStateDir } from './config.ts'

function parseOtlpHeaders(raw) {
  const headers = {}
  for (const part of String(raw ?? '').split(',')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key) headers[key] = value
  }
  return headers
}

function normalizeEndpoint(config: any = {}, env: any = {}) {
  const configTraces = config.otel?.tracesEndpoint
  if (typeof configTraces === 'string' && configTraces.trim()) return configTraces.trim()
  const configBase = config.otel?.endpoint
  if (typeof configBase === 'string' && configBase.trim()) return `${configBase.trim().replace(/\/+$/, '')}/v1/traces`
  const envTraces = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  if (typeof envTraces === 'string' && envTraces.trim()) return envTraces.trim()
  const envBase = env.OTEL_EXPORTER_OTLP_ENDPOINT
  if (typeof envBase !== 'string' || !envBase.trim()) return null
  return `${envBase.trim().replace(/\/+$/, '')}/v1/traces`
}

export function resolveOtelOptions(config: any = {}, cwd = process.cwd(), env = process.env) {
  const enabled = config.otel?.enabled === true || env.GEINI_OTEL_ENABLED === '1'
  if (!enabled) return { enabled: false }
  const endpoint = normalizeEndpoint(config, env)
  const file = config.otel?.file
    ? path.resolve(cwd, config.otel.file)
    : (endpoint ? null : path.join(projectStateDir(cwd), 'otel-spans.jsonl'))
  return {
    enabled: true,
    endpoint,
    file,
    headers: { ...parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS), ...(config.otel?.headers ?? {}) },
    serviceName: String(config.otel?.serviceName ?? 'geini-work'),
    timeoutMs: Number(config.otel?.timeoutMs) > 0 ? Number(config.otel.timeoutMs) : 3_000,
  }
}

export function createOtelExporter(options, { fetchImpl = globalThis.fetch }: any = {}) {
  if (!options?.enabled) return null
  const pending = []
  let inflight: Promise<any> = Promise.resolve()
  let closed = false
  let finalFlush = null
  const tracker = createOtelSpanTracker({
    newTraceId: () => randomBytes(16).toString('hex'),
    newSpanId: () => randomBytes(8).toString('hex'),
  })

  const exportSpans = async spans => {
    if (spans.length === 0) return { spans: 0 }
    const tasks = []
    if (options.endpoint) {
      const payload = buildOtlpTracesPayload(spans, { serviceName: options.serviceName })
      const response = await fetchImpl(options.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`OTel 导出失败：HTTP ${response.status}（检查 endpoint 或临时关闭 config.otel.enabled）`)
      }
      await response.body?.cancel()
      tasks.push(Promise.resolve())
    }
    if (options.file) {
      const lines = `${spans.map(span => JSON.stringify(span)).join('\n')}\n`
      tasks.push((async () => {
        await mkdir(path.dirname(options.file), { recursive: true })
        await appendFile(options.file, lines, 'utf8')
      })())
    }
    await Promise.all(tasks)
    return { spans: spans.length }
  }

  const api = {
    enabled: true,
    record(event, data: any = {}) {
      if (closed) return
      pending.push({ event, data, tsMs: data.ts ? Date.parse(data.ts) : Date.now() })
    },
    // 默认只导出已经闭合的 span；finalizeOpen=true 仅用于回合/会话收尾，把仍未闭合的 span 一并收口。
    // flush 串行链化：外部 await flush() 能同时等到自动触发的上一轮导出完成。
    flush({ finalizeOpen = false }: any = {}) {
      const run = inflight.then(async () => {
        const batch = pending.splice(0, pending.length)
        const completed = tracker.push(batch, Date.now())
        const spans = finalizeOpen ? [...completed, ...tracker.flushOpen(Date.now())] : completed
        return exportSpans(spans)
      })
      inflight = run.catch(() => {})
      return run
    },
    // 关闭导出器时必须收口未闭合 span 并等这次导出真正完成，调用方 await close() 即可。
    close() {
      if (finalFlush) return finalFlush
      closed = true
      finalFlush = api.flush({ finalizeOpen: true })
      return finalFlush
    },
  }
  return api
}
