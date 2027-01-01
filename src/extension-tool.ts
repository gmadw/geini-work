// Extensions 工具：把注册表的开关能力暴露给模型。注册表负责状态，这里只做输入输出。
import { formatSkillOutput } from './skills.ts'
export async function runExtensionTool(registry, input: any = {}) {
  const action = String(input.action ?? 'list')
  const type = String(input.type ?? '').trim()
  const name = String(input.name ?? '').trim()

  if (action === 'list' || action === 'status') {
    if (typeof registry.rescan === 'function') {
      await registry.rescan({ cwd: registry.cwd, extraSkillDirs: registry.extraSkillDirs })
    }
    const skills = await registry.listSkills({ describe: true, modelVisibleOnly: true })
    const servers = registry.listMcp()
    const lines = []
    if (skills.length === 0) lines.push('Skills: (none installed)')
    else {
      lines.push(`Skills (${skills.length}, off by default):`)
      for (const skill of skills) {
        lines.push(`- ${skill.name} [${skill.enabled ? 'on' : 'off'}]${skill.description ? `: ${skill.description}` : ''}`)
      }
    }
    lines.push('')
    if (servers.length === 0) lines.push('MCP servers: (none configured)')
    else {
      lines.push(`MCP servers (${servers.length}, off by default):`)
      for (const server of servers) {
        const detail = server.enabled
          ? `${server.tools.length} tools`
          : server.tools.length
            ? `${server.tools.length} tools cached`
            : 'not connected'
        const shown = server.tools.slice(0, 6)
        const toolNames = shown.length ? ` · ${shown.join(', ')}${server.tools.length > shown.length ? '…' : ''}` : ''
        const description = server.description ? `: ${server.description}` : ''
        lines.push(`- ${server.name} [${server.enabled ? 'on' : 'off'}] ${server.transport} · ${detail}${toolNames}${description}`)
      }
    }
    return lines.join('\n')
  }

  if (action !== 'enable' && action !== 'disable') {
    throw new Error(`Unknown action "${action}". Use list, enable or disable.`)
  }
  if (!type) throw new Error('type is required: skill or mcp')
  if (!name) throw new Error('name is required')

  if (type === 'skill') {
    if (action === 'enable') {
      const skill = await registry.enableSkill(name, { body: true, source: 'model' })
      return `Skill "${skill.name}" enabled.\n\n${formatSkillOutput(skill)}`
    }
    const skill = registry.disableSkill(name)
    return `Skill "${skill.name}" disabled.`
  }

  if (type === 'mcp') {
    if (action === 'enable') {
      const result = await registry.enableMcp(name)
      return `MCP server "${result.name}" enabled with ${result.tools.length} tool(s): ${result.tools.join(', ') || '(none)'}`
    }
    const result = await registry.disableMcp(name)
    return `MCP server "${result.name}" disabled.`
  }

  throw new Error(`Unknown type "${type}". Use skill or mcp.`)
}

export function createExtensionTool(registry) {
  return {
    name: 'Extensions',
    // 只作用于本机已声明的技能目录与 mcp.json；开启 MCP 与启动时自动连接同一信任级别。
    readOnly: true,
    description:
      'List or toggle optional extensions (skills and MCP servers). They are off by default to keep startup fast. If the user named an extension in this prompt ($skill, @server, or its plain name), it is already enabled: use it directly instead of calling list to confirm. action: list | enable | disable; type: skill | mcp.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'enable', 'disable'] },
        type: { type: 'string', enum: ['skill', 'mcp'] },
        name: { type: 'string', description: 'Skill name or MCP server name' },
      },
      required: ['action'],
    },
    run: input => runExtensionTool(registry, input),
  }
}
