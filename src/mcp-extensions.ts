// MCP 服务器在 ExtensionRegistry 上的连接、热刷新与断开：拆出扩展注册表本体，
// 让 list_changed 刷新只操作扩展实例绑定的 runtime registry，不碰全局工具表。
import { connectServers, refreshMcpToolCache, rememberMcpCatalog, mcpToolDefinition } from './mcp.ts'
import { TOOL_BY_NAME } from './tools.ts'
import { refreshMcpResources, scheduleMcpResourceRefresh, syncMcpResourceTools } from './mcp-resource-tools.ts'

const refreshChains = new WeakMap()
const changeHandlers = new WeakMap()
const resourceHandlers = new WeakMap()
const toolOf = (ext, name) => (ext.registry ? ext.registry.get(name) : TOOL_BY_NAME.get(name))

export async function connectMcpServer(ext, name, config) {
  const { clients, tools, errors } = await connectServers({ [name]: config }, { cwd: ext.cwd, cacheFile: ext.mcpToolCacheFile })
  if (errors.length > 0) {
    ext.recordMcpError(name, errors[0].error)
    throw new Error(errors[0].error)
  }
  const clash = tools.find(tool => toolOf(ext, tool.name) != null)
  if (clash) {
    for (const client of clients) {
      try {
        await client.close()
      } catch {
        // 关闭失败不影响冲突报错本身
      }
    }
    const message = `MCP 工具名冲突："${clash.name}" 已经被占用，服务器 ${name} 没有开启`
    ext.recordMcpError(name, message)
    throw new Error(message)
  }

  for (const tool of tools) ext.addTool(tool)
  const client = clients[0]
  ext.mcp.clients.push(client)
  ext.mcp.tools.push(...tools)
  ext.enabledMcp.set(name, { client, tools })
  const onListChanged = () => {
    void scheduleMcpToolRefresh(ext, name).catch(() => {
      // 刷新失败已在 scheduleMcpToolRefresh 内记入 mcp.errors，这里兜底避免未捕获拒绝。
    })
  }
  client.on?.('list_changed', onListChanged)
  let handlers = changeHandlers.get(ext)
  if (!handlers) changeHandlers.set(ext, handlers = new Map())
  handlers.set(name, onListChanged)
  // resources 能力：目录只在启用/通知刷新时拉取，正文由 McpResourceRead 按需读取，不进系统提示。
  const onResourcesChanged = () => {
    void scheduleMcpResourceRefresh(ext, name)
      .then(() => syncMcpResourceTools(ext))
      .catch(() => {
        // 刷新错误已记录在 entry.resourceError，不打断连接主流程。
      })
  }
  client.on?.('resources_changed', onResourcesChanged)
  client.on?.('resource_updated', onResourcesChanged)
  let resHandlers = resourceHandlers.get(ext)
  if (!resHandlers) resourceHandlers.set(ext, resHandlers = new Map())
  resHandlers.set(name, onResourcesChanged)
  if (client?.capabilities?.resources) {
    try {
      await refreshMcpResources(ext, name)
    } catch (error) {
      const entry = ext.enabledMcp.get(name)
      if (entry) entry.resourceError = `资源目录刷新失败：${error.message}`
    }
  }
  syncMcpResourceTools(ext)
  ext.version++
  ext.clearMcpError(name)
  const note = {
    description: String(client?.serverInfo?.title ?? client?.serverInfo?.name ?? ''),
    tools: tools.map(tool => tool.name),
  }
  ext.mcpNotes[name] = note
  try {
    await rememberMcpCatalog(name, note, { file: ext.mcpCatalogFile })
  } catch {
    // 画像缓存失败只是下次列表少一段描述，不能影响本次连接。
  }
  return { name, tools: tools.map(tool => tool.name) }
}

// notifications/tools/list_changed 触发：同一服务器多次通知按顺序串行刷新，不会并发交错覆盖。
export function scheduleMcpToolRefresh(ext, name) {
  let chains = refreshChains.get(ext)
  if (!chains) refreshChains.set(ext, chains = new Map())
  const previous = chains.get(name) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(() => refreshMcpTools(ext, name))
  const settled = run.catch(error => {
    ext.recordMcpError(name, `工具列表刷新失败：${error.message}`)
    return { name, error: error.message }
  })
  chains.set(name, settled.then(() => undefined))
  return settled
}

export async function refreshMcpTools(ext, name) {
  const entry = ext.enabledMcp.get(name)
  if (!entry) return { name, tools: [] }
  const freshTools = await entry.client.listTools()
  const oldTools = entry.tools ?? []
  const ownedNames = new Set(oldTools.map(tool => tool.name))
  const nextTools = []

  for (const rawTool of freshTools) {
    const def = mcpToolDefinition(entry.client, rawTool, ext.mcpCatalog.get(name))
    const existing = toolOf(ext, def.name)
    // 只允许替换/删除本服务器自己注册过的工具；与内置或其他服务器撞名时跳过新工具。
    if (existing && !ownedNames.has(def.name)) continue
    if (!existing) {
      ext.addTool(def)
    } else {
      if (ext.registry) ext.registry.set(def)
      else TOOL_BY_NAME.set(def.name, def)
      const index = ext.extraTools ? ext.extraTools.indexOf(existing) : -1
      if (index !== -1) ext.extraTools[index] = def
    }
    nextTools.push(def)
  }

  const keptNames = new Set(nextTools.map(tool => tool.name))
  for (const old of oldTools) {
    if (!keptNames.has(old.name)) ext.removeTool(old)
  }
  entry.tools.splice(0, entry.tools.length, ...nextTools)
  ext.mcp.tools.splice(0, ext.mcp.tools.length, ...ext.mcp.clients.flatMap(client => ext.enabledMcp.get(client.name)?.tools ?? []))
  ext.version++
  ext.clearMcpError(name)

  const note = {
    description: String(entry.client.serverInfo?.title ?? entry.client.serverInfo?.name ?? ext.mcpNotes[name]?.description ?? ''),
    tools: nextTools.map(tool => tool.name),
  }
  ext.mcpNotes[name] = note
  try {
    await rememberMcpCatalog(name, note, { file: ext.mcpCatalogFile })
  } catch {
    // 画像缓存失败不影响当前已刷新的内存工具表。
  }
  try {
    await refreshMcpToolCache(name, ext.mcpCatalog.get(name) ?? {}, freshTools, { file: ext.mcpToolCacheFile })
  } catch {
    // 工具缓存失败只影响下次连接速度，当前会话已拿到新清单。
  }
  ext.onToolsChanged?.(name, nextTools)
  return { name, tools: nextTools.map(tool => tool.name) }
}

export async function disableMcpServer(ext, name) {
  const entry = ext.enabledMcp.get(name)
  if (!entry) throw new Error(`MCP server "${name}" is not enabled`)
  const changeHandler = changeHandlers.get(ext)?.get(name)
  if (changeHandler) {
    entry.client.off?.('list_changed', changeHandler)
    changeHandlers.get(ext)?.delete(name)
  }
  const resourceHandler = resourceHandlers.get(ext)?.get(name)
  if (resourceHandler) {
    entry.client.off?.('resources_changed', resourceHandler)
    entry.client.off?.('resource_updated', resourceHandler)
    resourceHandlers.get(ext)?.delete(name)
  }
  ext.enabledMcp.delete(name)
  ext.clearSelected('mcp', name)
  ext.version++
  for (const tool of entry.tools) ext.removeTool(tool)
  syncMcpResourceTools(ext)
  const toolSet = new Set(entry.tools)
  for (let index = ext.mcp.tools.length - 1; index >= 0; index--) {
    if (toolSet.has(ext.mcp.tools[index])) ext.mcp.tools.splice(index, 1)
  }
  const clientIndex = ext.mcp.clients.indexOf(entry.client)
  if (clientIndex !== -1) ext.mcp.clients.splice(clientIndex, 1)
  try {
    await entry.client.close()
  } catch {
    // 进程可能已经退出，关闭失败无需上报
  }
  return { name }
}