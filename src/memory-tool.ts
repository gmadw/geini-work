// 让模型自己维护长期记忆：这是"每次使用变聪明"的写入侧。
// 写入走现有权限门（非只读工具），并且拒绝密钥、多行、超长与重复条目。
// 项目记忆默认，全局记忆跨工作区共享：两个作用域各自编号，写入前跨作用域去重。

import {
  compactMemory,
  isEntryInvalid,
  loadGlobalMemory,
  loadProjectMemory,
  recallMemory,
} from './memory.ts'
import { evidenceFor, evidenceLabel } from '../core/insights/memory-evidence.ts'
import { loadForgotten, unforget } from './forgotten.ts'
import { loadEvidence } from './memory-evidence.ts'
import { applyMemoryChange, commitMemoryRemove, resolveMemoryScope, forgottenAddMessage } from './memory-write.ts'

function resolveScope(input) {
  return resolveMemoryScope(input?.scope ?? 'project')
}

function entryLine(entry, index, evidence = null) {
  return `${index}. ${entry.date ? `[${entry.date}] ` : ''}${entry.text}${evidenceLabel(evidenceFor(evidence, entry.text))}`
}

// 已作废条目仍留在文件里（历史血缘），但不出现在列表里；序号沿用原始行号，remove 的 index 才对得上。
function groupBlock(label, entries, query, evidence = null) {
  const needle = String(query ?? '').toLowerCase().trim()
  const rows = entries
    .map((entry, position) => ({ entry, index: position + 1 }))
    .filter(item => !isEntryInvalid(item.entry, Date.now()))
    .filter(item => {
      if (!needle) return true
      const entry = item.entry
      return entry.text.toLowerCase().includes(needle) || (entry.tags ?? []).some(tag => tag.toLowerCase().includes(needle))
    })
  return { label, rows, lines: rows.map(item => entryLine(item.entry, item.index, evidence)) }
}

function compactLine(result) {
  const label = result.scope === 'global' ? '全局记忆' : '项目记忆'
  if (result.error) return `${label}：压缩失败：${result.error}`
  const backup = result.changed && result.backup ? result.backup : '无改动'
  const cold = result.archived ? `，${result.archived} 条移入冷层（可用 recall 检索）` : ''
  const coldError = result.coldError ? `；${result.coldError}` : ''
  return `${label}：${result.before} → ${result.after} 条，备份 ${backup}${cold}${coldError}`
}

export function createMemoryTool() {
  return {
    name: 'Memory',
    readOnly: false,
    description:
      'Maintain durable long-term memory: project memory is workspace-local (default), global memory is shared across every workspace. Add one-line facts, list/remove entries per scope, compress a scope by deduplicating, expiring old notes and trimming to the cap (evicted notes move to a cold layer, not deleted), or recall entries from both layers by keyword. Never store credentials, tokens or file contents. '
      + 'Memory add writes as an agent-sourced note (trust=unverified-external until the user confirms it): if it conflicts with an existing opposite rule it is NOT written directly; it is queued in the memory candidate list (geini memory review) together with the conflicting entry for human decision. Only explicit user directives can supersede an existing rule.',
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'what to do with memory (add / list / remove / compress / recall / forgotten / unforget)',

        },
        scope: {
          type: 'string',
          description:
            'memory scope: project (default, workspace-local) or global (shared across workspaces); compress and recall also accept all',
        },
        text: { type: 'string', description: 'one-line fact, required for action=add' },
        index: { type: 'number', description: '1-based entry number inside the chosen scope for action=remove' },
        query: { type: 'string', description: 'keyword filter for action=list; required for action=recall' },
        limit: { type: 'number', description: 'max entries returned by action=recall, default 10' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const cwd = ctx?.cwd
      if (!cwd) throw new Error('Memory 工具需要工作目录：ctx.cwd 缺失')
      const action = input?.action

      if (action === 'list') {
        const evidence = await loadEvidence(cwd)
        const groups = [
          groupBlock('Project', await loadProjectMemory(cwd), input.query, evidence),
          groupBlock('Global', await loadGlobalMemory(), input.query, evidence),
        ]
        if (groups.every(group => group.rows.length === 0)) return '(no memory entries)'
        return groups
          .map(group => [`${group.label} (${group.rows.length}):`, ...group.lines].join('\n'))
          .join('\n')
      }

      if (action === 'add') {
        const scope = resolveScope(input)
        // 校验、遗忘墓碑、跨作用域查重、极性冲突策略、追加与 evidence 累加统一在跨进程事务内完成。
        // 模型自己写入的来源固定为 agent（不可信外部/推断）：冲突只进候选队列，不直接覆盖旧规则。
        const result = await applyMemoryChange(cwd, input?.text, { scope, source: 'agent', sourceRef: `memory-tool:${scope}` })
        if (!result.written) {
          if (result.reason === 'conflict') {
            const pairs = (result.conflicts ?? []).map(item => `[${item.scope}] ${item.text}`).join('；')
            const mirror = result.mirrored?.length ? `，并镜像旧条目 ${result.mirrored.length} 条待审` : ''
            return `未直接写入（与现有记忆极性冲突）：${pairs}。新条已加入候选队列${result.candidateId ? ` #${result.candidateId}` : ''}${mirror}；用 geini memory review accept/reject 裁决，用户明确要求时才可直接取代旧规则。`
          }
          if (result.reason === 'forgotten') throw new Error(forgottenAddMessage(result.tombstone))
          return `未写入（${result.reason}）`
        }
        const superseded = result.superseded?.length ? `；已取代旧记忆：${result.superseded.join('；')}` : ''
        return `Added ${scope} memory #${result.index}${evidenceLabel(result.evidence)}${superseded}`
      }

      if (action === 'remove') {
        const scope = resolveScope(input)
        const { removed, index } = await commitMemoryRemove(cwd, input?.index, { scope, writeTombstone: true })
        return `Removed memory #${index}: ${removed.text}（已记入遗忘清单，换个说法也不会再写回）`
      }

      if (action === 'forgotten') {
        const [project, global] = await Promise.all([loadForgotten(cwd, 'project'), loadForgotten(cwd, 'global')])
        if (project.length === 0 && global.length === 0) return '(没有遗忘清单条目)'
        return [
          `Project (${project.length}):`,
          ...project.map((entry, index) => entryLine(entry, index + 1)),
          `Global (${global.length}):`,
          ...global.map((entry, index) => entryLine(entry, index + 1)),
        ].join('\n')
      }

      if (action === 'unforget') {
        const scope = resolveScope(input)
        const removed = await unforget(cwd, Number(input?.index), { scope })
        return `Unforgot #${input?.index}: ${removed.text}（现在可以重新写入这条记忆）`
      }

      if (action === 'recall') {
        const query = String(input?.query ?? '').trim()
        if (!query) throw new Error('recall 需要 query：给一个关键词或短语，用于在热层与冷层里排序检索')
        const requested = String(input?.scope ?? 'all').trim().toLowerCase()
        if (!['project', 'global', 'all'].includes(requested)) {
          throw new Error(`recall 的 scope "${input?.scope}" 不支持：只接受 project、global 或 all`)
        }
        const limit = Number.isInteger(Number(input?.limit)) ? Math.min(Math.max(Number(input.limit), 1), 50) : 10
        const mode = ctx?.config?.memoryRankingMode === 'legacy' ? 'legacy' : 'bm25'
        const result = await recallMemory(cwd, { query, scope: requested, limit, mode })
        if (result.items.length === 0) {
          return `No memory entries matched "${query}" (searched ${result.total} entries across hot and cold layers)`
        }
        const hot = result.items.filter(item => item.layer === 'hot').length
        const lines = result.items.map((item, index) => {
          const scope = item.scope === 'global' ? 'global' : 'project'
          return `${index + 1}. [${item.layer}/${scope}] ${item.date ? `[${item.date}] ` : ''}${item.text}`
        })
        return [
          `Recalled ${result.items.length} of ${result.total} entries for "${query}" (hot ${hot}, cold ${result.items.length - hot}):`,
          ...lines,
        ].join('\n')
      }

      if (action === 'compress') {
        const requested = String(input?.scope ?? 'project').trim().toLowerCase()
        if (!['project', 'global', 'all'].includes(requested)) {
          throw new Error(`compress 的 scope "${input?.scope}" 不支持：只接受 project、global 或 all`)
        }
        const result: any = await compactMemory(cwd, { scope: requested })
        if (requested === 'all') return result.results.map(compactLine).join('\n')
        return compactLine(result)
      }

      throw new Error(`未知 action "${action}"（只支持 add、list、remove、compress、recall、forgotten、unforget）`)
    },
  }
}
