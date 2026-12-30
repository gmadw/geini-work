// 助理路由表：项目与子 Agent 画像的归一化、合并与解析。
// 纯函数，不读文件、不取环境；宿主把配置读进来之后一律走这里。

import { parseWorkerRuntime } from './runtime.ts'

const NAME_SAFE = /[^A-Za-z0-9._-]+/g

export function normalizeName(value, fallback) {
  const name = String(value ?? '').trim().replace(NAME_SAFE, '-').replace(/^[.-]+|[.-]+$/g, '')
  return name || fallback
}

function entriesOf(raw, key) {
  const value = raw?.[key]
  if (Array.isArray(value)) return value.map(item => ({ ...item }))
  // 允许写成 { "name": { ... } } 的映射形式：少写一层数组，配置手写更省事。
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, any>).map(([name, item]) => ({ name, ...(item ?? {}) }))
  }
  return []
}

export function normalizeProject(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const path = String(raw.path ?? '').trim()
  if (!path) return null
  return {
    name: normalizeName(raw.name, `project-${index + 1}`),
    path,
    description: String(raw.description ?? '').trim(),
  }
}

export function normalizeAgent(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const tools = Array.isArray(raw.tools)
    ? raw.tools.map(tool => String(tool ?? '').trim()).filter(Boolean)
    : []
  const runtime = parseWorkerRuntime(raw.runtime)
  return {
    name: normalizeName(raw.name, `agent-${index + 1}`),
    description: String(raw.description ?? '').trim(),
    tools,
    prompt: String(raw.prompt ?? '').trim(),
    // 画像可以指定模型登记名：任务级 model 优先，其次是画像的 model，最后用父会话模型。
    model: String(raw.model ?? '').trim(),
    // 画像的 Worker 运行时：默认内置 geini Agent；也可写 "acp:<runner>" 或 { "acp": "<runner>" }。
    runtime: runtime.ok ? runtime.runtime : '',
    runtimeError: runtime.ok ? '' : runtime.error,
  }
}

export function normalizeRegistry(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const projects = entriesOf(source, 'projects')
    .map((item, index) => normalizeProject(item, index))
    .filter(Boolean)
  const agents = entriesOf(source, 'agents')
    .map((item, index) => normalizeAgent(item, index))
    .filter(Boolean)
  return { projects, agents }
}

// 后面的层覆盖前面的同名条目：与 MCP 的三层优先级一致，用户级配置说了算。
export function mergeRegistries(...registries) {
  const projects = new Map()
  const agents = new Map()
  for (const registry of registries) {
    for (const project of registry?.projects ?? []) projects.set(project.name.toLowerCase(), project)
    for (const agent of registry?.agents ?? []) agents.set(agent.name.toLowerCase(), agent)
  }
  return { projects: [...projects.values()], agents: [...agents.values()] }
}

function sameName(entry, wanted) {
  return entry.name.toLowerCase() === String(wanted ?? '').trim().toLowerCase()
}

// 项目可以按名字找，也可以直接写路径：用户口述时两种说法都可能出现。
export function resolveProject(registry, wanted) {
  const list = registry?.projects ?? []
  const needle = String(wanted ?? '').trim()
  if (!needle) return null
  return (
    list.find(project => sameName(project, needle)) ??
    list.find(project => project.path.toLowerCase() === needle.toLowerCase()) ??
    null
  )
}

export function resolveAgent(registry, wanted) {
  const list = registry?.agents ?? []
  const needle = String(wanted ?? '').trim()
  if (!needle) return null
  return list.find(agent => sameName(agent, needle)) ?? null
}

export function describeRegistry(registry) {
  const projects = registry?.projects ?? []
  const agents = registry?.agents ?? []
  const lines = []
  if (projects.length === 0) lines.push('(no projects registered)')
  else {
    lines.push(`Projects (${projects.length}):`)
    for (const project of projects) {
      lines.push(`- ${project.name}  ${project.path}${project.description ? `  — ${project.description}` : ''}`)
    }
  }
  if (agents.length === 0) lines.push('(no agent profiles; tasks run with the default worker profile)')
  else {
    lines.push(`Agents (${agents.length}):`)
    for (const agent of agents) {
      const tools = agent.tools.length ? `  tools: ${agent.tools.join(', ')}` : ''
      const model = agent.model ? `  model: ${agent.model}` : ''
      lines.push(`- ${agent.name}${agent.description ? `  — ${agent.description}` : ''}${tools}${model}`)
    }
  }
  return lines.join('\n')
}
