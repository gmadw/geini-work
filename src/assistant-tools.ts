// 助理的感知工具 Perceive 与 Route 的兼容出口：Route 实现见 route-tool.ts。

import { describeRegistry, resolveProject } from '../core/assistant/registry.ts'
import { openTodos } from '../core/assistant/loop.ts'
import { renderRunsText } from '../core/assistant/runs.ts'
import { listSpaces } from './spaces.ts'
import { listSops } from './sop-store.ts'
import { gitLog, gitStatus } from './versions.ts'
import { loadGlobalMemory, loadProjectMemory } from './memory.ts'
import { selectMemory } from '../core/insights/memory-rank.ts'

export { createRouteTool } from './route-tool.ts'

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) {
    throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
  }
  return state
}

function relevantMemoryLines(entries, query, { maxItems = 3, budgetChars = 900, mode = 'bm25' }: any = {}) {
  if (!entries?.length) return []
  const options = { query, now: Date.now(), maxItems, budgetChars, mode, requireRelevant: true, keepPinned: true }
  return selectMemory(entries, options).selected.map(item => `- ${item.entry.date ? `[${item.entry.date}] ` : ''}${item.entry.text}`)
}

async function projectLine(project, cache, query = '', mode = 'bm25') {
  // 同一轮里 Perceive 可能被调用多次：git 子进程与记忆读取按项目缓存，避免重复 IO。
  let pending = cache?.get(project.path)
  if (!pending) {
    pending = Promise.all([
      gitStatus(project.path),
      gitLog(project.path, { limit: 1 }),
      loadProjectMemory(project.path).catch(() => []),
    ])
    cache?.set(project.path, pending)
  }
  const [status, log, memory] = await pending
  const parts = [`- ${project.name}  ${project.path}`]
  if (!status.ok) parts.push('  版本：非 git 仓库或 git 不可用')
  else {
    const head = log.ok ? log.commits[0] : null
    parts.push(`  工作区：${status.dirty ? `${status.entries.length} 处未提交改动` : '干净'}`)
    parts.push(head ? `  HEAD：${head.short} ${head.subject}` : '  HEAD：还没有提交')
  }
  parts.push(`  项目记忆：${memory.length} 条`)
  const relevant = relevantMemoryLines(memory, query, { mode })
  if (relevant.length) parts.push(`  相关记忆：\n${relevant.map(line => `  ${line}`).join('\n')}`)
  if (project.description) parts.push(`  说明：${project.description}`)
  return parts.join('\n')
}

export function createPerceiveTool() {
  return {
    name: 'Perceive',
    readOnly: true,
    description:
      'Read the current state before deciding anything: registered projects and agent profiles, each project\'s git status and HEAD, relevant global and cross-project memories, open todos, active/recent multi-workspace runs and the last round\'s results. Call it at the start of every cycle instead of guessing.',
    input_schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'only inspect this registered project' },
        query: { type: 'string', description: 'goal used to select relevant memories; defaults to the current cycle goal' },
      },
      required: [],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const wanted = String(input?.project ?? '').trim()
      if (wanted && !resolveProject(state.registry, wanted)) {
        throw new Error(`路由表里没有项目 "${wanted}"：可用项目见下方清单`)
      }
      const projects = wanted ? [resolveProject(state.registry, wanted)] : state.registry.projects
      const query = String(input?.query ?? state.cycle?.goal ?? '').trim()
      const memoryMode = state.agent?.config?.memoryRankingMode === 'legacy' ? 'legacy' : 'bm25'
      const lines = [describeRegistry(state.registry), '', '## 项目状态']
      const projectLines = await Promise.all(projects.map(project => projectLine(project, state.perceiveCache, query, memoryMode)))
      for (const line of projectLines) lines.push(line)

      state.globalMemoryCache ??= loadGlobalMemory().catch(() => [])
      const globalMemory = relevantMemoryLines(await state.globalMemoryCache, query, { mode: memoryMode })
      if (globalMemory.length) lines.push('', '## 相关全局记忆', ...globalMemory)

      const open = openTodos(ctx.todos)
      lines.push('', `## 待办（未完成 ${open.length}）`)
      for (const todo of open) lines.push(`- [${todo.status}] ${todo.content}`)

      const spaces = await listSpaces(state.agent.cwd).catch(() => [])
      lines.push('', `## 事项（${spaces.length}）`)
      for (const space of spaces.slice(0, 12)) {
        lines.push(`- ${space.name}${space.goal ? `：${space.goal}` : ''}`)
      }

      const sops = await listSops(state.agent.cwd).catch(() => [])
      lines.push('', `## SOP 模板（${sops.length}）`)
      if (!sops.length) lines.push('- 无（在 .geini/sops/<name>.json 写模板）')
      for (const sop of sops.slice(0, 12)) {
        lines.push(sop.error ? `- ${sop.name} 模板有误：${sop.error}` : `- ${sop.name}（${sop.stages} 个阶段）${sop.description ? `：${sop.description}` : ''}`)
      }

      if (state.runs) {
        await state.runs.ready
        lines.push('', renderRunsText(state.runs.runs, { project: wanted, limit: 8 }))
      }

      const cycle = state.cycle
      if (cycle) {
        lines.push('', `## 闭环状态`)
        lines.push(`目标：${cycle.goal || '(未记录)'}`)
        lines.push(`已完成 ${cycle.rounds}/${cycle.maxCycles} 轮，累计派发 ${cycle.dispatched} 个任务`)
        for (const result of state.round?.results ?? []) {
          lines.push(`- [${result.id}] ${result.ok ? '完成' : `失败：${result.error}`}`)
        }
      }
      if (state.pendingCycle) {
        lines.push('', `## 未完成交接`)
        lines.push(`上一轮的目标：${state.pendingCycle.goal || '(未记录)'}`)
        lines.push(`还剩 ${open.length} 项待办；用户下一条消息会接着这个闭环继续，除非他换了目标。`)
      }
      return lines.join('\n')
    },
  }
}
