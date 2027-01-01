import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseFrontmatter, readSkillDescription, createSkillTool, bundledSkillsDir, skillInvocationOf } from './skills.ts'
import { enrichMcpServers, loadMcpCatalog } from './mcp.ts'
import { connectMcpServer, disableMcpServer, refreshMcpTools as refreshMcpToolsOn, scheduleMcpToolRefresh as scheduleMcpRefreshOn } from './mcp-extensions.ts'
import { registerTool, TOOL_BY_NAME } from './tools.ts'
import { mentionsSkill, mentionsMcp, extensionPromptBlock } from './extension-mentions.ts'
import { createExtensionTool } from './extension-tool.ts'
import { AGENTS_HOME } from './shared-agents.ts'
import { carriedSkillEntry, extensionSkillDirs, scanSkillCatalog, skillInvocationFlags } from './extension-skill-catalog.ts'

export { extensionSkillDirs } from './extension-skill-catalog.ts'

export class ExtensionRegistry {
  declare enabledSkills: any
  declare mentioned: any
  declare mcp: any

  declare cwd: any
  declare registry: any
  declare mcpCatalogFile: any
  declare mcpToolCacheFile: any
  declare onToolsChanged: any
  declare extraSkillDirs: any
  declare bundledDir: any
  declare agentsHome: any
  declare catalog: any
  declare mcpCatalog: any
  declare mcpNotes: any
  declare enabledMcp: any
  declare pendingMcp: any
  declare selected: any
  declare pendingSelected: any
  declare version: any
  declare extraTools: any
  declare skillTool: any
  declare tool: any

  constructor({ cwd, extraSkillDirs = [], agentsHome = AGENTS_HOME, mcpServers = {}, mcpNotes = {}, mcpCatalogFile, mcpToolCacheFile, registry = null, bundledDir = bundledSkillsDir() }: any = {}) {
    this.cwd = cwd
    this.registry = registry
    this.mcpCatalogFile = mcpCatalogFile
    this.mcpToolCacheFile = mcpToolCacheFile
    this.onToolsChanged = null
    this.extraSkillDirs = extraSkillDirs
    this.bundledDir = bundledDir
    this.agentsHome = agentsHome
    this.catalog = new Map()
    this.mcpCatalog = new Map(Object.entries(mcpServers ?? {}))
    this.mcpNotes = { ...(mcpNotes ?? {}) }
    this.enabledSkills = new Map()
    this.enabledMcp = new Map()
    this.pendingMcp = new Map()
    // 本轮用户点名的扩展：只影响系统提示里的“已经替你打开”说明。
    this.mentioned = { skills: [], mcp: [] }
    // 斜杠命令或选择器显式指定的扩展：下一轮必须提醒模型调用，消费后清空。
    this.selected = { skills: [], mcp: [] }
    this.pendingSelected = { skills: [], mcp: [] }
    this.version = 0
    this.mcp = { clients: [], tools: [], errors: [] }
    this.extraTools = null
    // 技能列表缓存在同一个 Map 上，Skill 工具闭包读到的永远是最新状态。
    this.skillTool = createSkillTool(this.enabledSkills)
    this.skillTool.readOnly = true
    this.tool = createExtensionTool(this)
  }

  bindTools(extraTools) {
    this.extraTools = Array.isArray(extraTools) ? extraTools : null
    this.addTool(this.tool)
  }

  addTool(tool) {
    this.registry ? this.registry.register(tool) : registerTool(tool)
    if (this.extraTools && !this.extraTools.includes(tool)) this.extraTools.push(tool)
  }

  removeTool(tool) {
    const name = typeof tool === 'string' ? tool : tool?.name
    if (!name) return
    // 本地注册表只移除本地层，不碰全局回退表；无本地表时只删自己注册的那份，避免误删外部同名工具。
    let current = tool
    if (this.registry) {
      if (!this.registry.remove(tool)) return
      current = this.extraTools?.find(item => item?.name === name)
    } else {
      current = TOOL_BY_NAME.get(name)
      if (!current || (typeof tool !== 'string' && current !== tool) || !TOOL_BY_NAME.delete(name)) return
    }
    const index = this.extraTools?.indexOf(current) ?? -1
    if (index !== -1) this.extraTools.splice(index, 1)
  }

  syncSkillTool() {
    if (this.enabledSkills.size > 0) this.addTool(this.skillTool)
    else this.removeTool(this.skillTool)
  }

  get skills() {
    return this.enabledSkills
  }

  async rescan({ cwd = this.cwd, extraSkillDirs = this.extraSkillDirs }: any = {}) {
    this.cwd = cwd
    this.extraSkillDirs = extraSkillDirs
    const dirs = extensionSkillDirs({ cwd, extraDirs: extraSkillDirs, agentsHome: this.agentsHome, bundledDir: this.bundledDir })
    const next = await scanSkillCatalog(dirs, this.catalog)

    // 目录消失的技能如果仍处于开启状态，保留其条目，避免切换工作区时被静默关掉。
    for (const [name, skill] of this.enabledSkills) {
      const known = [...next.values()].some(entry => entry.name.toLowerCase() === name.toLowerCase())
      if (!known && !next.has(name)) next.set(name, carriedSkillEntry(name, skill))
    }

    this.catalog = next
    return this
  }

  resolveSkill(name) {
    const needle = String(name ?? '').trim().toLowerCase()
    if (!needle) return null
    for (const entry of this.catalog.values()) {
      if (entry.name.toLowerCase() === needle || entry.dir.toLowerCase() === needle) return entry
    }
    return null
  }

  async describe(entry) {
    if (entry.description !== undefined && entry.invocation !== undefined) return entry
    try {
      const data: any = await readSkillDescription(entry.file)
      if (entry.description === undefined) entry.description = String(data.description ?? '').replace(/\s+/g, ' ').trim()
      if (data.name && !entry.name) entry.name = data.name
      const invocation = skillInvocationOf(data)
      entry.invocation = invocation.invocation
      entry.userInvocable = invocation.userInvocable
      entry.modelInvocable = invocation.modelInvocable
    } catch {
      if (entry.description === undefined) entry.description = ''
      if (entry.invocation === undefined) entry.invocation = 'both'
      if (entry.userInvocable === undefined) entry.userInvocable = true
      if (entry.modelInvocable === undefined) entry.modelInvocable = true
    }
    return entry
  }

  async listSkills({ describe = false, modelVisibleOnly = false, userVisibleOnly = false }: any = {}) {
    const list = []
    for (const entry of this.catalog.values()) {
      if (describe) await this.describe(entry)
      const modelInvocable = entry.modelInvocable !== false
      const userInvocable = entry.userInvocable !== false
      if (modelVisibleOnly && !modelInvocable) continue
      if (userVisibleOnly && !userInvocable) continue
      list.push({
        name: entry.name,
        dir: entry.dir,
        description: entry.description ?? '',
        enabled: this.enabledSkills.has(entry.name),
        invocation: entry.invocation ?? 'both',
        userInvocable,
        modelInvocable,
      })
    }
    return list
  }

  skillChoices() {
    return [...this.catalog.values()]
      .filter(entry => entry.userInvocable !== false && entry.invocation !== 'model' && entry.invocation !== 'none')
      .map(entry => ({
        value: entry.name,
        label: entry.name,
        description: '',
      }))
  }

  listMcp() {
    return [...this.mcpCatalog.entries()].map(([name, config]) => {
      const client = this.mcp.clients.find(item => item.name === name)
      const note = this.mcpNotes[name]
      const tools = client ? client.tools : (note?.tools ?? []).map(tool => ({ name: tool }))
      const description = String(
        config?.description ?? config?.title ?? note?.description ?? client?.serverInfo?.title ?? '',
      ).trim()
      return {
        name,
        enabled: Boolean(client),
        transport: config?.type === 'http' || config?.type === 'sse' || (!config?.command && config?.url) ? 'http' : 'stdio',
        description,
        cached: Boolean(!client && note),
        tools: tools.map(tool => tool.name),
      }
    })
  }

  async enableSkill(name, { body = false, selected = false, source = 'user' }: any = {}) {
    let entry = this.resolveSkill(name)
    if (!entry) {
      // 会话内刚写到磁盘的技能还没进 catalog：启用前先重扫一次目录再判 Unknown，不要求用户重启会话。
      await this.rescan({ cwd: this.cwd, extraSkillDirs: this.extraSkillDirs })
      entry = this.resolveSkill(name)
    }
    if (!entry) {
      const available = [...this.catalog.values()].map(item => item.name).join(', ') || '(none)'
      throw new Error(`Unknown skill "${name}". Available: ${available}`)
    }
    await this.describe(entry)
    const { modelInvocable, userInvocable } = skillInvocationFlags(entry)
    if (source === 'model' && !modelInvocable) {
      throw new Error(`技能 "${entry.name}" 禁止模型调用（disable-model-invocation / invocation=user）；请用户用 /skills ${entry.name} 显式调用。`)
    }
    if (source !== 'model' && !userInvocable) {
      throw new Error(`技能 "${entry.name}" 禁止用户显式调用（user-invocable: false / invocation=model），只允许模型按需触发。`)
    }
    const skill = {
      name: entry.name,
      description: entry.description ?? '',
      file: entry.file,
      invocation: entry.invocation ?? 'both',
      userInvocable,
      modelInvocable,
    }
    this.enabledSkills.set(skill.name, skill)
    // 只有模型可见技能才进入“已指定给模型”的清单；user-only 技能由用户斜杠命令直接消费。
    if (selected && modelInvocable) this.markSelected('skills', skill.name)
    this.version++
    this.syncSkillTool()
    if (!body) return skill
    const text = await readFile(entry.file, 'utf8')
    return { ...skill, body: parseFrontmatter(text).body.trim() }
  }

  disableSkill(name) {
    const entry = this.resolveSkill(name)
    const key = entry?.name ?? String(name ?? '').trim()
    if (!this.enabledSkills.has(key)) throw new Error(`Skill "${name}" is not enabled`)
    this.enabledSkills.delete(key)
    this.clearSelected('skills', key)
    this.version++
    this.syncSkillTool()
    return { name: key }
  }

  async enableMcp(name, { selected = false }: any = {}) {
    const config = this.mcpCatalog.get(name)
    if (!config) {
      const available = [...this.mcpCatalog.keys()].join(', ') || '(none)'
      throw new Error(`Unknown MCP server "${name}". Available: ${available}`)
    }
    const mark = result => {
      if (selected) this.markSelected('mcp', name)
      return result
    }
    const existing = this.mcp.clients.find(client => client.name === name)
    if (existing) return mark({ name, tools: existing.tools.map(tool => tool.name) })
    if (this.pendingMcp.has(name)) return this.pendingMcp.get(name).then(mark)

    const pending = this.connectMcp(name, config).then(mark).finally(() => this.pendingMcp.delete(name))
    this.pendingMcp.set(name, pending)
    return pending
  }

  async connectMcp(name, config) {
    return connectMcpServer(this, name, config)
  }

  scheduleMcpToolRefresh(name) {
    return scheduleMcpRefreshOn(this, name)
  }

  refreshMcpTools(name) {
    return refreshMcpToolsOn(this, name)
  }

  async disableMcp(name) {
    return disableMcpServer(this, name)
  }

  recordMcpError(name, error) {
    this.clearMcpError(name)
    this.mcp.errors.push({ name, error })
  }

  clearMcpError(name) {
    for (let index = this.mcp.errors.length - 1; index >= 0; index--) {
      if (this.mcp.errors[index].name === name) this.mcp.errors.splice(index, 1)
    }
  }

  markSelected(type, name) {
    if (!this.pendingSelected[type].includes(name)) this.pendingSelected[type].push(name)
  }

  clearSelected(type, name) {
    for (const target of [this.selected, this.pendingSelected]) {
      const index = target[type].indexOf(name)
      if (index !== -1) target[type].splice(index, 1)
    }
  }

  // 新会话/新工作区从全关开始：关闭全部技能与 MCP，回到默认状态。
  async reset() {
    for (const name of [...this.enabledMcp.keys()]) {
      try {
        await this.disableMcp(name)
      } catch {
        // 进程可能已退出，重置继续往下走
      }
    }
    if (this.enabledSkills.size > 0) {
      this.enabledSkills.clear()
      this.version++
      this.syncSkillTool()
    }
    this.mentioned = { skills: [], mcp: [] }
    this.selected = { skills: [], mcp: [] }
    this.pendingSelected = { skills: [], mcp: [] }
    return this
  }

  async enableFromPrompt(text) {
    const raw = String(text ?? '')
    const result = { skills: [], mcp: [], failed: [], mentioned: { skills: [], mcp: [] } }
    this.selected = {
      skills: [...this.pendingSelected.skills],
      mcp: [...this.pendingSelected.mcp],
    }
    this.pendingSelected = { skills: [], mcp: [] }
    this.mentioned = result.mentioned
    if (!raw.trim()) return result

    for (const entry of [...this.catalog.values()]) {
      // user-only / 禁用模型调用的技能不会被用户自然语言点名自动带进模型上下文；只能走 /skills 显式调用。
      if (entry.modelInvocable === false || entry.invocation === 'user' || entry.invocation === 'none') continue
      const named =
        mentionsSkill(raw, entry.name) || (entry.dir !== entry.name && mentionsSkill(raw, entry.dir))
      if (!named) continue
      if (!result.mentioned.skills.includes(entry.name)) result.mentioned.skills.push(entry.name)
      if (this.enabledSkills.has(entry.name)) continue
      try {
        const skill = await this.enableSkill(entry.name)
        result.skills.push(skill.name)
      } catch (error) {
        result.failed.push({ type: 'skill', name: entry.name, error: error.message })
      }
    }

    for (const name of this.mcpCatalog.keys()) {
      if (!mentionsMcp(raw, name)) continue
      if (!result.mentioned.mcp.includes(name)) result.mentioned.mcp.push(name)
      if (this.enabledMcp.has(name)) continue
      try {
        await this.enableMcp(name)
        result.mcp.push(name)
      } catch (error) {
        result.failed.push({ type: 'mcp', name, error: error.message })
      }
    }

    return result
  }

  promptBlock() {
    const modelSkills = [...this.catalog.values()]
      .filter(entry => entry.modelInvocable !== false && entry.invocation !== 'user' && entry.invocation !== 'none')
    const modelSkillNames = new Set(modelSkills.map(entry => entry.name))
    const selectedSkills = [...new Set([...this.selected.skills, ...this.pendingSelected.skills])]
      .map(name => this.enabledSkills.get(name))
      .filter(skill => skill && modelSkillNames.has(skill.name) && skill.modelInvocable !== false && skill.invocation !== 'user' && skill.invocation !== 'none')
    const selectedServers = [...new Set([...this.selected.mcp, ...this.pendingSelected.mcp])]
      .map(name => this.enabledMcp.get(name))
      .filter(Boolean)
      .map(({ client, tools }) => ({ name: client.name, tools: tools.map(tool => tool.name) }))
    return extensionPromptBlock({
      skills: modelSkills.map(entry => entry.name),
      servers: [...this.mcpCatalog.keys()],
      enabledSkills: [...this.enabledSkills.values()]
        .filter(skill => modelSkillNames.has(skill.name) && skill.modelInvocable !== false && skill.invocation !== 'user' && skill.invocation !== 'none')
        .map(skill => skill.name),
      enabledServers: [...this.enabledMcp.keys()],
      mentioned: {
        skills: (this.mentioned.skills ?? []).filter(name => modelSkillNames.has(name)),
        mcp: this.mentioned.mcp ?? [],
      },
      selectedSkills,
      selectedServers,
    })
  }
}

export async function createExtensionRegistry(options: any = {}) {
  const mcpNotes = await loadMcpCatalog()
  const mcpServers = await enrichMcpServers(options.mcpServers ?? {}, { cwd: options.cwd })
  const registry = new ExtensionRegistry({ ...options, mcpServers, mcpNotes })
  await registry.rescan({ cwd: options.cwd })
  return registry
}
