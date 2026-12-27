import { loadHooks, mergeHooks } from './hooks.ts'
import { loadSharedHooks } from './shared-agents.ts'
import { loadPlugins } from './plugins.ts'
import { createExtensionRegistry } from './extensions.ts'
import { loadMcpConfig, loadProjectMcpServers, mergeMcpServers } from './mcp.ts'
import { BUILTIN_MCP_SERVERS } from '../core/mcp-builtin.ts'
import { createToolRegistry, TOOL_BY_NAME } from './tools.ts'
import { createWorktreeTools } from './worktree.ts'
import { createTaskTool, createTaskManageTool } from './subagent.ts'
import { createAcpTool } from './acp.ts'
import { createVerifyTool } from './verify.ts'
import { loadAcpRunners } from './acp-runners.ts'
import { loadMemory } from './memory.ts'

// runner 配置写错不该拖垮整个会话：读不出来就当没配，但必须让人看见原因。
async function readAcpRunners() {
  try {
    const loaded = await loadAcpRunners()
    return loaded.runners
  } catch (error) {
    process.stderr.write(`ACP runner 配置已忽略：${error.message}\n`)
    return []
  }
}

export async function createRuntime({ cwd, enableMcp = true, enablePlugins = true, agentsHome }: any = {}) {
  const plugin = enablePlugins
    ? await loadPlugins()
    : { plugins: [], extraSkillDirs: [], hooks: {}, mcpServers: {}, commands: {} }

  // 优先级：全局内置（context7 / deepwiki）< 项目级内置 < 插件 < 用户级 mcp.json。同名时后者覆盖前者，
  // 后者写 null / { "disabled": true } 还能把前面的同名服务器整个屏蔽掉。
  const projectMcp = enableMcp ? await loadProjectMcpServers(cwd) : {}
  const servers = mergeMcpServers(BUILTIN_MCP_SERVERS, projectMcp, plugin.mcpServers, await loadMcpConfig())

  // 每个 runtime 自带一张工具表：扩展 / MCP / Task / Verify 只注册到这里，
  // 全局表保持内置与助理工具不变，同进程里并存两个 runtime 也不会撞名。
  const registry = createToolRegistry()
  // 技能与 MCP 默认全部关闭：这里只建立目录清单，不读 SKILL.md 正文、不拉起任何 MCP 进程。
  const extensions = await createExtensionRegistry({
    cwd,
    extraSkillDirs: plugin.extraSkillDirs,
    agentsHome,
    mcpServers: enableMcp ? servers : {},
    registry,
  })

  const sharedHooks = await loadSharedHooks(agentsHome ? { home: agentsHome } : undefined)
  const hooks = mergeHooks(sharedHooks, await loadHooks(), plugin.hooks)
  const memory = await loadMemory(cwd)

  const extraTools = []
  extensions.bindTools(extraTools)
  extraTools.push(...createWorktreeTools())
  extraTools.push(createTaskTool())
  extraTools.push(createTaskManageTool())
  const acpRunners = await readAcpRunners()
  extraTools.push(createAcpTool({ runners: acpRunners }))
  extraTools.push(createVerifyTool({ runners: acpRunners }))
  const registered = []
  try {
    for (const tool of extraTools) {
      registry.register(tool)
      registered.push(tool)
    }
  } catch (error) {
    for (const tool of registered) registry.remove(tool)
    for (const client of extensions.mcp.clients) {
      try {
        await client.close()
      } catch {
      }
    }
    throw error
  }

  return {
    skills: extensions.skills,
    extensions,
    hooks,
    plugins: plugin.plugins,
    commands: plugin.commands,
    mcp: extensions.mcp,
    extraTools,
    registry,
    memory,
  }
}

export async function shutdownRuntime(runtime) {
  for (const client of runtime?.mcp?.clients ?? []) {
    try {
      await client.close()
    } catch {
    }
  }
  const tools = runtime?.extraTools ?? []
  if (runtime?.registry) {
    for (const tool of tools) runtime.registry.remove(tool)
    return
  }
  for (const tool of tools) {
    if (TOOL_BY_NAME.get(tool.name) === tool) TOOL_BY_NAME.delete(tool.name)
  }
}
