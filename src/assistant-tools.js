
// 助理的两个编排工具：Perceive（感知当前状态）与 Route（把任务派发给项目/子 Agent）。
// 工具本身不实现执行，执行由 ctx.assistant 注入的 spawnWorker 完成。

import { describeRegistry, resolveAgent, resolveProject } from '../core/assistant/registry.js'
import { normalizeTasks, taskLevels } from '../core/assistant/plan.js'
import { runTaskGraph } from '../core/parallel.js'
import { summarizeResult } from '../core/assistant/context.js'
import { spaceExcerpt } from '../core/assistant/space.js'
import { openTodos, repeatedTasks } from '../core/assistant/loop.js'
import { readSpace, listSpaces } from './spaces.js'
import { gitLog, gitStatus } from './versions.js'
import { loadGlobalMemory, loadMemory, loadProjectMemory } from './memory.js'
import { selectMemory } from '../core/insights/memory-rank.js'
import { resolveWorkerTools } from './worker-tools.js'
import { resolveModelEntry } from './model-registry.js'

// 执行 Agent 的结论超过这个长度就整篇落盘：Router 的上下文只留摘要，
// 需要全文时按路径读回，避免长任务的结论把 Router 的窗口挤爆。
const ARTIFACT_THRESHOLD = 2000
const DEFAULT_MAX_PARALLEL = 3

function requireState(ctx) {
  const state = ctx?.assistant
  if (!state) {
    throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
  }
  return state
}

function currentProjectName(state) {
  const current = resolveProject(state.registry, state.agent.cwd)
  return current?.name ?? ''
}

function relevantMemoryLines(entries, query, { maxItems = 3, budgetChars = 900, mode = 'bm25' } = {}) {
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
      'Read the current state before deciding anything: registered projects and agent profiles, each project\'s git status and HEAD, relevant global and cross-project memories, open todos and the last round\'s results. Call it at the start of every cycle instead of guessing.',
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
      const projects = wanted
        ? [resolveProject(state.registry, wanted)]
        : state.registry.projects
      const query = String(input?.query ?? state.cycle?.goal ?? '').trim()
      const memoryMode = state.agent?.config?.memoryRankingMode === 'legacy' ? 'legacy' : 'bm25'
      const lines = [describeRegistry(state.registry), '', '## 项目状态']
      // 每个项目两次 git 子进程：串行等会把一轮感知拖成几秒，并行后再拼回原顺序。
      const projectLines = await Promise.all(projects.map(project => projectLine(project, state.perceiveCache, query, memoryMode)))
      for (const line of projectLines) lines.push(line)

      state.globalMemoryCache ??= loadGlobalMemory().catch(() => [])
      const globalMemory = relevantMemoryLines(await state.globalMemoryCache, query, { mode: memoryMode })
      if (globalMemory.length) lines.push('', '## 相关全局记忆', ...globalMemory)

      const open = openTodos(ctx.todos)
      lines.push('', `## 待办（未完成 ${open.length}）`)
      for (const todo of open) lines.push(`- [${todo.status}] ${todo.content}`)

      // 事项是跨任务的工作单位：先摆名字与目标，细节由 Space get / read 深挖。
      const spaces = await listSpaces(state.agent.cwd).catch(() => [])
      lines.push('', `## 事项（${spaces.length}）`)
      for (const space of spaces.slice(0, 12)) {
        lines.push(`- ${space.name}${space.goal ? `：${space.goal}` : ''}`)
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

export function createRouteTool() {
  return {
    name: 'Route',
    readOnly: false,
    description:
      'Dispatch self-contained tasks to projects and sub-agents. Tasks in one call that do not depend on each other run in parallel; a task with depends_on waits for those tasks and receives their conclusions. Each worker only sees its own task brief plus the memory relevant to that task, so every goal must be complete on its own. A task can pick agent (profile), model (registered model name/id), timeout_ms, and retry/fallback options: retries, fallback_agent, fallback_model.',
    input_schema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'short id used by depends_on and in the timeline' },
              project: { type: 'string', description: 'registered project name; defaults to the current workspace' },
              agent: { type: 'string', description: 'registered agent profile name; defaults to the built-in worker' },
              model: { type: 'string', description: '模型登记表里的名称或模型 ID；覆盖画像与 Router 模型' },
              goal: { type: 'string', description: 'complete instructions; the worker has no memory of this conversation' },
              context: { type: 'string', description: 'user intent, background and confirmed facts needed by this task' },
              acceptance: { type: 'string', description: 'verifiable completion conditions, tests or expected output' },
              constraints: { type: 'array', items: { type: 'string' }, description: 'scope boundaries, non-goals and safety constraints' },
              files: { type: 'array', items: { type: 'string' }, description: 'paths worth reading first' },
              notes: { type: 'string', description: 'extra context only this task needs' },
              depends_on: { type: 'array', items: { type: 'string' }, description: 'ids of tasks that must finish first' },
              space: {
                type: 'string',
                description: '事项名或 id：任务归到这件事下，执行 Agent 会拿到简报摘录（约定、待定问题、下一步）',
              },
              continues: {
                type: 'string',
                description: '上一次这件事的任务 id：返工或续做时复用它的对话与结论，不要从零重读材料',
              },
              timeout_ms: { type: 'number', description: '这个任务的执行超时毫秒数（覆盖 assistantWorkerTimeoutMs）' },
              retries: { type: 'number', description: '首次失败或超时后最多再试几次（默认 0，不自动重试）' },
              fallback_agent: { type: 'string', description: '重试时改用的画像名' },
              fallback_model: { type: 'string', description: '重试时改用的模型登记名或 ID' },
            },
            required: ['goal', 'acceptance'],
          },
        },
      },
      required: ['tasks'],
    },
    async run(input, ctx) {
      const state = requireState(ctx)
      const { tasks, errors } = normalizeTasks(input, { defaultProject: currentProjectName(state) })
      if (errors.length) throw new Error(`派发计划有误：\n${errors.join('\n')}`)
      if (tasks.length === 0) throw new Error('Route 需要至少一个任务：每个任务写清 goal')

      const targets = new Map()
      const profileErrors = []
      for (const task of tasks) {
        const project = task.project ? resolveProject(state.registry, task.project) : resolveProject(state.registry, state.agent.cwd)
        if (!project) {
          throw new Error(
            `任务 "${task.id}" 指向的项目 "${task.project}" 不在路由表里：先跑 Perceive 看可用项目，或在 assistant.json 里注册它`,
          )
        }
        const agent = task.agent ? resolveAgent(state.registry, task.agent) : null
        if (task.agent && !agent) {
          throw new Error(`任务 "${task.id}" 指向的画像 "${task.agent}" 不在路由表里：可用画像见 Perceive`)
        }
        // 画像的工具清单先在这里验一遍：派发出去才发现工具集是空的，整批任务都白跑。
        if (agent) {
          try {
            resolveWorkerTools(agent, state.agent?.registry ?? null)
          } catch (error) {
            profileErrors.push(`任务 "${task.id}"：${error.message}`)
          }
        }
        // 重试降级画像与任务/画像模型都在派发前校验，缺哪项当场说清，不让整批任务跑到一半才失败。
        const fallbackAgent = task.fallbackAgent ? resolveAgent(state.registry, task.fallbackAgent) : null
        if (task.fallbackAgent && !fallbackAgent) {
          throw new Error(`任务 "${task.id}" 的 fallback_agent "${task.fallbackAgent}" 不在路由表里：可用画像见 Perceive`)
        }
        if (fallbackAgent) {
          try {
            resolveWorkerTools(fallbackAgent, state.agent?.registry ?? null)
          } catch (error) {
            profileErrors.push(`任务 "${task.id}" 的 fallback_agent：${error.message}`)
          }
        }
        const modelNames = [
          task.model,
          task.model ? '' : agent?.model,
          task.fallbackModel,
          task.fallbackModel ? '' : fallbackAgent?.model,
        ].filter(Boolean)
        for (const wanted of modelNames) {
          try {
            await resolveModelEntry(wanted)
          } catch (error) {
            profileErrors.push(`任务 "${task.id}"：${error.message}`)
          }
        }
        targets.set(task.id, { project, agent, fallbackAgent })
      }
      if (profileErrors.length) throw new Error(`派发计划有误：\n${profileErrors.join('\n')}`)

      const { levels, errors: levelErrors } = taskLevels(tasks)
      if (levelErrors.length) throw new Error(`派发计划有误：\n${levelErrors.join('\n')}`)

      // 已成功过的任务原样重派会把副作用再做一遍：整批拒绝，让 Router 换 id 或改写 goal。
      const repeats = repeatedTasks(tasks, state.cycle?.completed)
      if (repeats.length) {
        const done = state.cycle.completed
        throw new Error(
          `派发计划有误：${repeats
            .map(task => `任务 ${task.id} 已在第 ${done[task.id].round} 轮成功完成（goal 相同）`)
            .join('；')}。` +
            '重复派发会重复执行副作用（写文件、发消息、跑迁移）；要改就换 id，或把 goal 改写成真正不同的事。',
        )
      }

      const inherited = {}
      const summaries = []
      // 事项简报每件事只读一次：同一批任务落在同一件事下时，不要每个任务各读一遍。
      const spaceTexts = new Map()
      for (const task of tasks) {
        if (!task.space || spaceTexts.has(task.space)) continue
        try {
          const { space, sections } = await readSpace(state.agent.cwd, task.space)
          spaceTexts.set(task.space, spaceExcerpt(space, sections))
        } catch (error) {
          throw new Error(`任务 "${task.id}" 指向的事项「${task.space}」读不出：${error.message}`)
        }
      }
      const maxParallel = Math.max(1, Number(state.maxParallel) || DEFAULT_MAX_PARALLEL)
      // 同一个项目派多个任务时，记忆只读一次；并发 worker 各自读一遍只是重复 IO。
      const memoryByProject = new Map()
      const memoryFor = project => {
        if (!memoryByProject.has(project.path)) {
          memoryByProject.set(project.path, loadMemory(project.path).catch(() => []))
        }
        return memoryByProject.get(project.path)
      }
      const records = new Map()
      // 任务一结束就把结果记进 inherited：下游任务依赖它，必须在被调度前就绪。
      const recordOutcome = async (task, outcome, durationMs, skipped = false, attempts = 1) => {
        const artifact =
          !skipped && outcome.ok && typeof ctx.saveArtifact === 'function' && (outcome.text ?? '').length > ARTIFACT_THRESHOLD
            ? await ctx.saveArtifact(outcome.text, { prefix: `task-${task.id}` }).catch(() => null)
            : null
        const record = {
          id: task.id,
          goal: task.goal,
          ok: outcome.ok,
          text: outcome.text ?? '',
          error: outcome.error ?? '',
          durationMs,
          attempts,
          skipped,
          artifact: artifact ?? '',
          status: outcome.status ?? (outcome.ok ? 'completed' : 'error'),
          endReason: outcome.endReason ?? (outcome.ok ? 'completed' : 'error'),
          openTodos: outcome.openTodos ?? [],
          verification: outcome.verification ?? null,
          resumed: outcome.resumed === true,
          summary: outcome.ok ? (outcome.text ?? '').split('\n')[0].slice(0, 120) : '',
        }
        records.set(task.id, record)
        inherited[task.id] = outcome.ok
          ? artifact
            ? `${outcome.text}\n\n（全文已落盘：${artifact}）`
            : outcome.text
          : `（上游任务 ${task.id} 失败：${outcome.error}）`
        return record
      }

      // 依赖感知调度：一个任务的上游一完成，下游就启动，不等同批的其他慢任务；
      // 上游失败时下游仍按原语义跳过并写明原因。
      const settled = await runTaskGraph(tasks, {
        limit: maxParallel,
        run: async task => {
          const started = Date.now()
          const target = targets.get(task.id)
          const memory = await memoryFor(target.project)
          const maxRetries = Math.max(0, Number(task.retries) || 0)
          let attempt = 0
          let outcome = null
          let current = {
            project: target.project,
            agent: target.agent,
            model: task.model || target.agent?.model || '',
            timeoutMs: task.timeoutMs || 0,
          }
          // 失败/超时可显式重试（retries）；fallback_agent / fallback_model 只在重试时替换，
          // 首次仍按原画像与模型执行，避免悄悄换掉用户预期的执行者。
          while (true) {
            attempt += 1
            outcome = await state.spawnWorker(task, {
              ...current,
              memory,
              results: inherited,
              todos: ctx.todos,
              space: spaceTexts.get(task.space) ?? '',
              attempt,
            })
            if (outcome.ok || attempt > maxRetries) break
            const nextAgent = target.fallbackAgent ?? current.agent
            const nextModel = task.fallbackModel || (target.fallbackAgent ? target.fallbackAgent.model : '') || current.model
            await state.agent.logLedger?.('route_task_retry', {
              id: task.id,
              attempt,
              error: String(outcome.error ?? '').slice(0, 300),
              endReason: outcome.endReason ?? null,
              agent: nextAgent?.name ?? null,
              model: nextModel || null,
            })
            current = { ...current, agent: nextAgent, model: nextModel }
          }
          const durationMs = Date.now() - started
          await recordOutcome(task, outcome, durationMs, false, attempt)
          return { task, outcome, durationMs, skipped: false, attempts: attempt }
        },
        isFailure: entry => entry?.skipped === true || entry?.outcome?.ok === false,
        skip: (task, blocked) => ({
          task,
          durationMs: 0,
          skipped: true,
          outcome: { ok: false, text: '', error: `上游任务 ${blocked.join('、')} 失败，已跳过` },
        }),
      })
      for (const { task, outcome, durationMs, skipped } of settled) {
        const record = skipped
          ? await recordOutcome(task, outcome, durationMs, true)
          : records.get(task.id)
        if (!record) continue
        summaries.push(record)
        if (!skipped) state.round.dispatched += 1
        state.round.results.push(record)
      }

      const done = summaries.filter(item => item.ok).length
      const skippedCount = summaries.filter(item => item.skipped).length
      const head =
        `派发 ${tasks.length} 个任务（${levels.length} 批，${done} 个完成）` +
        (skippedCount ? `，${skippedCount} 个因上游失败跳过` : '')
      const body = summaries.map(record =>
        summarizeResult(
          { id: record.id, project: targets.get(record.id).project.name, agent: targets.get(record.id).agent?.name },
          record,
        ),
      )
      const artifacts = summaries.filter(record => record.artifact).map(record => `- [${record.id}] ${record.artifact}`)
      if (artifacts.length) body.push(`长结论全文（需要细节就 Read）：\n${artifacts.join('\n')}`)
      return [head, ...body].join('\n\n')
    },
  }
}
