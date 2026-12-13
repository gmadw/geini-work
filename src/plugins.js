import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.js'
import { isDirectoryEntry } from './plugin-source.js'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// 加载与安装共用同一份校验：listing 只跳过坏清单，安装则要把原因报给用户。
export function parsePluginManifest(text) {
  const manifest = JSON.parse(text)
  if (!isRecord(manifest)) throw new Error('plugin.json 必须是一个 JSON 对象')
  for (const key of ['name', 'version', 'description']) {
    if (manifest[key] !== undefined && typeof manifest[key] !== 'string') {
      throw new Error(`plugin.json 的 ${key} 必须是字符串`)
    }
  }
  return manifest
}

export async function loadPlugins() {
  const dir = geiniPath('plugins')
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return { plugins: [], extraSkillDirs: [], hooks: {}, mcpServers: {}, commands: {} }
    throw error
  }

  const plugins = []
  const extraSkillDirs = []
  const hooks = {}
  const mcpServers = {}
  const commands = {}

  for (const entry of entries) {
    if (!(await isDirectoryEntry(dir, entry))) continue
    const pluginDir = path.join(dir, entry.name)
    const manifestPath = path.join(pluginDir, 'plugin.json')

    let manifest
    try {
      manifest = parsePluginManifest(await readFile(manifestPath, 'utf8'))
    } catch {
      continue
    }

    const plugin = {
      name: manifest.name || entry.name,
      version: manifest.version || '0.0.0',
      description: manifest.description || '',
      dir: pluginDir,
      manifest,
    }
    plugins.push(plugin)

    if (Array.isArray(manifest.skills)) {
      for (const skillRel of manifest.skills) {
        if (typeof skillRel === 'string') extraSkillDirs.push(path.resolve(pluginDir, skillRel))
      }
    }

    if (isRecord(manifest.hooks)) for (const [event, list] of Object.entries(manifest.hooks)) {
      if (!Array.isArray(list)) continue
      hooks[event] = [
        ...(hooks[event] ?? []),
        ...list
          .filter(item => item && typeof item.command === 'string')
          .map(item => ({ ...item, cwd: pluginDir })),
      ]
    }

    if (isRecord(manifest.mcpServers)) {
      for (const [serverName, serverConfig] of Object.entries(manifest.mcpServers)) {
        if (mcpServers[serverName] || !isRecord(serverConfig)) continue
        mcpServers[serverName] = serverConfig
      }
    }

    if (isRecord(manifest.commands)) {
      for (const [commandName, commandPath] of Object.entries(manifest.commands)) {
        if (commands[commandName] || typeof commandPath !== 'string') continue
        commands[commandName] = {
          plugin: plugin.name,
          file: path.resolve(pluginDir, commandPath),
        }
      }
    }
  }

  return { plugins, extraSkillDirs, hooks, mcpServers, commands }
}