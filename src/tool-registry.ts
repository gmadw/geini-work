// 工具表的两种作用域：全局表（内置工具 + 助理工具）与 runtime 级注册表（扩展 / MCP / Task …）。
// runtime 注册表读时回退全局表、写时只落本地层，多个 runtime 并存也不会互相覆盖。

import { toolMetadataFor } from '../core/tool-policy.ts'

export const TOOL_BY_NAME = new Map()

export function initToolRegistry(defs) {
  for (const def of defs ?? []) TOOL_BY_NAME.set(def.name, def)
}

function assertToolDefinition(def) {
  if (!def || !def.name) throw new Error('tool definition needs a name')
}

function alreadyRegistered(name) {
  return new Error(`Tool already registered with a different definition: ${name}`)
}

function toolDefinition(t) {
  return {
    name: t.name,
    description: t.description,
    input_schema: t.input_schema,
    ...toolMetadataFor(t.name, t),
    ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
  }
}

export function registerTool(def) {
  assertToolDefinition(def)
  const existing = TOOL_BY_NAME.get(def.name)
  if (existing && existing !== def) throw alreadyRegistered(def.name)
  TOOL_BY_NAME.set(def.name, def)
  return def
}

export function createToolRegistry({ fallback = TOOL_BY_NAME }: any = {}) {
  const local = new Map()
  return {
    get(name) {
      return local.get(name) ?? fallback.get(name)
    },
    has(name) {
      return local.has(name) || fallback.has(name)
    },
    register(def) {
      assertToolDefinition(def)
      // 只与本地层同名项判冲突：本地工具允许遮蔽全局回退表里的同名实例（如别处塞进 TOOL_BY_NAME 的 Task）。
      const existing = local.get(def.name)
      if (existing && existing !== def) throw alreadyRegistered(def.name)
      local.set(def.name, def)
      return def
    },
    // 替换同名工具（Skill 工具按当前会话重装）：语义等同 Map.set，不走冲突检查。
    set(def) {
      assertToolDefinition(def)
      local.set(def.name, def)
      return def
    },
    remove(tool) {
      const name = typeof tool === 'string' ? tool : tool?.name
      if (!name) return false
      const current = local.get(name)
      if (!current || (typeof tool !== 'string' && current !== tool)) return false
      return local.delete(name)
    },
    values() {
      const merged = new Map(fallback)
      for (const [name, def] of local) merged.set(name, def)
      return [...merged.values()]
    },
    definitions() {
      return this.values().map(toolDefinition)
    },
  }
}

export function toolDefinitions(registry = null) {
  if (registry?.definitions) return registry.definitions()
  return [...TOOL_BY_NAME.values()].map(toolDefinition)
}
