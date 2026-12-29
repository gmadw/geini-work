
import { readFileSync } from 'node:fs'
import { createClient as createCoreClient, LlmError, isContextOverflowError, parseServerContextLimit } from '../core/client.ts'
import { prepareMediaPayload } from './media.ts'

export { LlmError, isContextOverflowError, parseServerContextLimit }

function loadScenarioFromEnv() {
  const file = process.env.GEINI_MOCK_SCRIPT
  if (!file) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function createClient(config) {
  const client = createCoreClient(config, { scenario: loadScenarioFromEnv() })
  if (client.mock) return client
  const mediaCache = new Map()
  return {
    ...client,
    async createMessage(payload) {
      return client.createMessage(await prepareMediaPayload(payload, client.provider, mediaCache))
    },
    async createMessageStream(payload) {
      return client.createMessageStream(await prepareMediaPayload(payload, client.provider, mediaCache))
    },
  }
}
