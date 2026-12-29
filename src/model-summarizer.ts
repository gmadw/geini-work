// AI生成
import { createClient } from './llm.ts'
import { applyModelEntry, resolveModelEntry } from './model-registry.ts'
import { accountModelResponse } from './model-call-accounting.ts'

const CLIENTS = new WeakMap()

async function createSummarizerClient(host) {
  const entry = await resolveModelEntry(host.config.summarizerModel)
  const factory = host.advisorClientFactory ?? createClient
  return factory(applyModelEntry(host.config, entry))
}

export async function summarizerClientFor(host, fallbackClient) {
  if (!String(host?.config?.summarizerModel ?? '').trim()) return fallbackClient
  let pending = CLIENTS.get(host)
  if (!pending) {
    pending = createSummarizerClient(host)
    CLIENTS.set(host, pending)
  }
  try {
    return await pending
  } catch (error) {
    CLIENTS.delete(host)
    await host.logLedger?.('summarizer_model_fallback', {
      model: host.config.summarizerModel,
      error: String(error.message ?? error).slice(0, 300),
    })
    return fallbackClient
  }
}

export function responseText(response) {
  return (response?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

export async function summarizeWithDedicatedModel({ host, system, text, fallback, signal = null }) {
  if (!host || !String(host.config?.summarizerModel ?? '').trim()) return fallback
  try {
    const client = await summarizerClientFor(host, null)
    if (!client) return fallback
    const response = await client.createMessage({
      system,
      messages: [{ role: 'user', content: String(text ?? '').slice(0, 30_000) }],
      tools: [],
      signal: signal ?? host.signal,
    })
    accountModelResponse(host, response, { role: 'summarizer', dedicated: true, modelLabel: host?.config?.summarizerModel || null })
    return responseText(response) || fallback
  } catch (error) {
    if (host.signal?.aborted || signal?.aborted || error?.name === 'AbortError') throw error
    await host.logLedger?.('summarizer_model_fallback', {
      model: host.config.summarizerModel,
      error: String(error.message ?? error).slice(0, 300),
    })
    return fallback
  }
}
