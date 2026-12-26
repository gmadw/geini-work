// 让模型自己维护长期记忆：这是"每次使用变聪明"的写入侧。
// 写入走现有权限门（非只读工具），并且拒绝密钥、多行、超长与重复条目。
// 项目记忆默认，全局记忆跨工作区共享：两个作用域各自编号，写入前跨作用域去重。

import {
  addMemory,
  compactMemory,
  isEntryInvalid,
  loadGlobalMemory,
  loadProjectMemory,
  recallMemory,
  removeMemory,
  today,
} from './memory.ts'
import { validateMemoryText } from '../core/insights/guards.ts'
import { normalizeMemoryKey } from '../core/insights/memory-rank.ts'
import { evidenceFor, evidenceLabel } from '../core/insights/memory-evidence.ts'
import { findForgotten, forgetText, listForgotten, loadForgotten, unforget } from './forgotten.ts'
import { loadEvidence, recordEvidence } from './memory-evidence.ts'

const SCOPE_LABEL = { project: '项目', global: '全局' }

function resolveScope(input) {
  const scope = String(input?.scope ?? 'project').trim().toLowerCase()
  if (scope !== 'project' && scope !== 'global') {
    throw new Error(`scope "${input?.scope}" 不支持：add/list/remove 只接受 project 或 global`)
  }
  return scope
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
      'Maintain durable long-term memory: project memory is workspace-local (default), global memory is shared across every workspace. Add one-line facts, list/remove entries per scope, compress a scope by deduplicating, expiring old notes and trimming to the cap (evicted notes move to a cold layer, not deleted), or recall entries from both layers by keyword. Never store credentials, tokens or file contents.',
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'list', 'remove', 'compress', 'recall', 'forgotten', 'unforget'],
          description: 'what to do with memory',
        },
        scope: {
          type: 'string',
          enum: ['project', 'global', 'all'],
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
        const check = validateMemoryText(input?.text)
        if (!check.ok) throw new Error(`记忆写入被拒绝（${check.reason}）：${check.hint}`)
        const scope = resolveScope(input)
        const other = scope === 'global' ? 'project' : 'global'
        // 用户删过的条目：换个说法也不写回去。要恢复得显式 unforget，不能靠模型猜。
        const tombstone = await findForgotten(cwd, check.text)
        if (tombstone) {
          throw new Error(
            `这条记忆在 ${tombstone.date || '之前'} 被删除过（${tombstone.scope === 'global' ? '全局' : '项目'}遗忘清单），` +
              '换个说法也不会写回。用户明确要求重新记住时，先用 action: "unforget" 从遗忘清单移除它。',
          )
        }
        const key = normalizeMemoryKey(check.text)
        const target = scope === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
        const duplicate = target.findIndex(entry => normalizeMemoryKey(entry.text) === key && !isEntryInvalid(entry, Date.now()))
        if (duplicate !== -1) {
          const evidence = await recordEvidence(cwd, check.text)
          throw new Error(
            `已有等价记忆在${SCOPE_LABEL[scope]}第 ${duplicate + 1} 条${evidenceLabel(evidence)}，不需要重复写入；要改内容先 remove 再 add`,
          )
        }
        const otherEntries = other === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
        const crossDuplicate = otherEntries.findIndex(entry => normalizeMemoryKey(entry.text) === key && !isEntryInvalid(entry, Date.now()))
        if (crossDuplicate !== -1) {
          const evidence = await recordEvidence(cwd, check.text)
          throw new Error(
            `已有等价记忆在${SCOPE_LABEL[other]}第 ${crossDuplicate + 1} 条${evidenceLabel(evidence)}，不需要重复写入；要改内容先 remove 再 add`,
          )
        }
        await addMemory(cwd, check.text, { date: today(), scope })
        const evidence = await recordEvidence(cwd, check.text)
        return `Added ${scope} memory #${target.length + 1}${evidenceLabel(evidence)}`
      }

      if (action === 'remove') {
        const scope = resolveScope(input)
        const entries = scope === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
        const index = Number(input?.index)
        if (!Number.isInteger(index) || index < 1 || index > entries.length) {
          const other = scope === 'global' ? 'project' : 'global'
          throw new Error(
            `记忆 #${input?.index} 不存在：${SCOPE_LABEL[scope]}组当前共 ${entries.length} 条；如果该编号在${SCOPE_LABEL[other]}组，请加 scope: "${other}"`,
          )
        }
        const removed = await removeMemory(cwd, index, { scope })
        // 删除即遗忘：写一条墓碑，之后换个说法写回也会被拦下。
        await forgetText(cwd, removed.text, { scope, date: today() })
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
