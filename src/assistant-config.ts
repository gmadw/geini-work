// 路由表配置：项目级 <cwd>/assistant.json 与用户级 ~/.geini/assistant.json，
// 后者覆盖前者（与 MCP 的分层优先级一致）；当前工作区总会作为可路由项目出现。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { mergeRegistries, normalizeRegistry } from '../core/assistant/registry.ts'

export const ASSISTANT_FILE = 'assistant.json'

export const userAssistantFile = () => geiniPath(ASSISTANT_FILE)
export const projectAssistantFile = cwd => path.join(cwd, ASSISTANT_FILE)

async function readRegistryFile(file, base) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    // 没有配置文件是常态：只有当前目录一个项目时也能用。
    if (error?.code === 'ENOENT') return { projects: [], agents: [] }
    throw new Error(`读取路由表失败：${file}（${error.message}）`)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`路由表 ${file} 不是有效的 JSON：${error.message}`)
  }
  const registry = normalizeRegistry(parsed)
  // 相对路径按配置文件所在目录解析：配置写在哪，就相对哪。
  return {
    projects: registry.projects.map(project => ({ ...project, path: path.resolve(base, project.path) })),
    agents: registry.agents,
  }
}

function withCurrentProject(registry, cwd) {
  if (!cwd) return registry
  const resolved = path.resolve(cwd)
  const known = registry.projects.some(project => path.resolve(project.path) === resolved)
  if (known) return registry
  return {
    projects: [...registry.projects, { name: path.basename(resolved) || 'workspace', path: resolved, description: '当前工作区' }],
    agents: registry.agents,
  }
}

export async function loadAssistantRegistry({ cwd, includeCwd = true }: any = {}) {
  const [project, user] = await Promise.all([
    cwd ? readRegistryFile(projectAssistantFile(cwd), cwd) : { projects: [], agents: [] },
    readRegistryFile(userAssistantFile(), path.dirname(userAssistantFile())),
  ])
  const merged = mergeRegistries(project, user)
  return includeCwd ? withCurrentProject(merged, cwd) : merged
}
