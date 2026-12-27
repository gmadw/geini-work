// `/mcp trust` 与 Web `/api/extensions/mcp/trust` 共用的信任开关落盘与运行时同步逻辑：
// 两边都更新用户级 mcp.json，并把 mcpCatalog 与已连接服务器的工具 readOnly 一起刷新。
import { geiniPath } from './config.ts'
import { setMcpServerTrust } from './extension-add.ts'
import { refreshMcpTools } from './mcp-extensions.ts'

function trustStateOf(config: any) {
  if (config?.builtin === true) return { trusted: true, reason: 'builtin' }
  if (config?.trustReadOnlyHint === true) return { trusted: true, reason: 'trustReadOnlyHint' }
  return { trusted: false, reason: 'external default (not trusted)' }
}

export async function applyMcpTrustChange({ name, trustReadOnlyHint, registry, file = geiniPath('mcp.json') }: any = {}) {
  const saved = await setMcpServerTrust({
    name,
    trustReadOnlyHint,
    file,
    fallbackConfig: registry?.mcpCatalog?.get?.(name) ?? null,
  })
  if (registry?.mcpCatalog instanceof Map) {
    registry.mcpCatalog.set(saved.name, saved.config)
    if (typeof registry.version === 'number') registry.version += 1
    // 开关已持久化且目录已更新；已连接服务器的 tools/list 瞬时失败不该把开关误报为失败，
    // 下次启用或 list_changed 刷新仍会带上新配置重建定义。
    await refreshMcpTools(registry, saved.name).catch(() => {})
  }
  return { ...saved, ...trustStateOf(saved.config) }
}

export async function runMcpTrustCommand(words: string[] = [], { registry, output, file = geiniPath('mcp.json') }: any) {
  const say = text => output?.(text)
  const usage = 'Usage: /mcp trust <name> on|off   （或 /mcp trust 查看各服务器的只读信任状态）'
  const catalog = registry?.mcpCatalog instanceof Map ? registry.mcpCatalog : null
  const [name, rawMode] = words
  if (!name) {
    say(usage)
    if (catalog?.size) {
      const lines = [...catalog.entries()].slice(0, 50).map(([key, config]) => {
        const state = trustStateOf(config)
        return `- ${key}: ${state.trusted ? 'trusted' : 'not trusted'} (${state.reason})`
      })
      say(lines.join('\n'))
    }
    return
  }
  if (rawMode === undefined) {
    const config = catalog?.get(name)
    if (!config) {
      say(`Unknown MCP server "${name}".`)
      return
    }
    const state = trustStateOf(config)
    say(`MCP ${name}: readOnlyHint ${state.trusted ? 'trusted' : 'not trusted'} (${state.reason}).\n${usage}`)
    return
  }
  const mode = rawMode.toLowerCase()
  if (mode !== 'on' && mode !== 'off') {
    say(usage)
    return
  }
  try {
    const result = await applyMcpTrustChange({ name, trustReadOnlyHint: mode === 'on', registry, file })
    say(`MCP ${name}: readOnlyHint trust ${mode === 'on' ? 'ON' : 'OFF'} (effective: ${result.trusted ? 'trusted' : 'not trusted'}, ${result.reason}; saved to ${result.file}).`)
  } catch (error) {
    say(error instanceof Error ? error.message : String(error))
  }
}
