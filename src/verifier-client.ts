// AI生成
import { createClient } from './llm.ts'
import { applyModelEntry, resolveModelEntry } from './model-registry.ts'

const CLIENTS = new WeakMap()

export async function verifierClientFor(host) {
  if (!String(host?.config?.verifierModel ?? '').trim()) return null
  let pending = CLIENTS.get(host)
  if (!pending) {
    pending = (async () => {
      const entry = await resolveModelEntry(host.config.verifierModel)
      const factory = host.advisorClientFactory ?? createClient
      return factory(applyModelEntry(host.config, entry))
    })()
    CLIENTS.set(host, pending)
  }
  try {
    return await pending
  } catch (error) {
    CLIENTS.delete(host)
    throw error
  }
}
