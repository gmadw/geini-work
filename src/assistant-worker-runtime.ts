// 按目标工作区隔离的 runtime 池（引用计数）：
// Route 曾经把 router.registry 交给所有项目的执行 Agent，A 工作区开启的 MCP 工具闭包会渗进 B 工作区。
// 这里每个工作区一份 runtime：同名 MCP 按目标项目 catalog 在该项目 cwd 下重新连接，结束后关闭子进程。

import path from 'node:path'
import { createRuntime, shutdownRuntime } from './runtime.ts'

const pool = new Map()

function poolKey(cwd) {
  const resolved = path.resolve(cwd)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function connectInheritedMcp(router, runtime) {
  const names = typeof router.enabledMcpNames === 'function' ? router.enabledMcpNames() : []
  const warnings = []
  for (const name of names) {
    if (!runtime.extensions?.mcpCatalog?.has?.(name)) continue
    try {
      await runtime.extensions.enableMcp(name)
    } catch (error) {
      warnings.push(`MCP ${name} 在 ${runtime.extensions.cwd} 连接失败：${error.message}`)
    }
  }
  return warnings
}

export async function acquireWorkerRuntime(router, project, { createRuntimeFn = createRuntime }: any = {}) {
  const key = poolKey(project.path)
  let entry = pool.get(key)
  if (!entry) {
    const ready = (async () => {
      const runtime = await createRuntimeFn({
        cwd: project.path,
        enableMcp: router.runtime?.enableMcp !== false,
        enablePlugins: router.runtime?.enablePlugins !== false,
      })
      // 记忆由 spawnWorker 按任务相关性切片注入，关掉 runtime 的全量记忆块避免重复。
      runtime.memory = []
      const mcpWarnings = await connectInheritedMcp(router, runtime)
      return { runtime, mcpWarnings }
    })()
    entry = { refs: 0, ready }
    pool.set(key, entry)
  }
  entry.refs += 1
  let value
  try {
    value = await entry.ready
  } catch (error) {
    entry.refs -= 1
    if (pool.get(key) === entry) pool.delete(key)
    throw error
  }
  let released = false
  return {
    runtime: value.runtime,
    mcpWarnings: value.mcpWarnings,
    release: async () => {
      if (released) return
      released = true
      entry.refs -= 1
      if (entry.refs > 0) return
      if (pool.get(key) === entry) pool.delete(key)
      await shutdownRuntime(value.runtime)
    },
  }
}

export async function closeWorkerRuntimes() {
  const entries = [...pool.values()]
  pool.clear()
  await Promise.all(entries.map(entry => entry.ready.then(value => shutdownRuntime(value.runtime)).catch(() => {})))
}
