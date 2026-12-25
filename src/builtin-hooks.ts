// 内置记忆钩子：不读 hooks.json，外部配置无法关闭或替换，只能由配置开关关闭。
// 只做两件事：用户显式说"记住"时写一条记忆；回合结束时确定性压缩。
// 任何失败都只作为旁路信息返回，绝不抛错、绝不阻断提问。

import { extractMemoryDirective, normalizeScope } from '../core/memory.ts'
import { guardToolUse } from '../core/guard.ts'
import { validateMemoryText } from '../core/insights/guards.ts'
import { normalizeMemoryKey } from '../core/insights/memory-rank.ts'
import {
  addMemory,
  compactMemory,
  loadGlobalMemory,
  loadProjectMemory,
} from './memory.ts'

const SCOPES = ['project', 'global']

function scopeLabel(scope) {
  return scope === 'global' ? '全局' : '项目'
}

function readScope(cwd, scope) {
  return scope === 'global' ? loadGlobalMemory() : loadProjectMemory(cwd)
}

async function onUserPromptSubmit(payload, { cwd, config }) {
  if (config.memoryAutoWrite === false) return { context: '' }
  const directive = extractMemoryDirective(payload?.prompt)
  if (!directive) return { context: '' }

  const check = validateMemoryText(directive.text)
  if (!check.ok) return { context: '', skipped: { reason: check.reason } }

  const scope = normalizeScope(directive.scope)
  const key = normalizeMemoryKey(check.text)
  const target = await readScope(cwd, scope)
  const duplicate = target.findIndex(entry => normalizeMemoryKey(entry.text) === key)
  if (duplicate !== -1) {
    return {
      context: `[内置记忆钩子] 已有等价记忆（${scopeLabel(scope)} #${duplicate + 1}），未重复写入`,
    }
  }

  const otherScope = scope === 'global' ? 'project' : 'global'
  const other = await readScope(cwd, otherScope)
  const crossDuplicate = other.findIndex(entry => normalizeMemoryKey(entry.text) === key)
  if (crossDuplicate !== -1) {
    return {
      context: `[内置记忆钩子] 已有等价记忆（${scopeLabel(otherScope)} #${crossDuplicate + 1}），未重复写入`,
    }
  }

  await addMemory(cwd, check.text, { scope })
  const index = target.length + 1
  return {
    context: `[内置记忆钩子] 已写入${scopeLabel(scope)}记忆 #${index}：${check.text}`,
    write: { scope, index, chars: check.text.length },
  }
}

async function onStop({ cwd, config, now }) {
  if (config.memoryAutoCompact === false) return { compacted: [] }
  const compacted = []
  const errors = []
  for (const scope of SCOPES) {
    const result: any = await compactMemory(cwd, {
      scope,
      now,
      maxEntries: config.memoryMaxEntries,
      retentionDays: config.memoryRetentionDays,
    })
    if (result.changed) compacted.push(result)
    if (result.error) errors.push({ scope, error: result.error })
  }
  return errors.length ? { compacted, errors } : { compacted }
}

function onPreToolUse(payload) {
  const verdict = guardToolUse(payload?.tool_name, payload?.tool_input)
  if (verdict.action === 'deny') return { blocked: true, reason: `[内置安全守卫] ${verdict.reason}` }
  if (verdict.action === 'ask') return { ask: true, askReason: `[内置安全守卫] ${verdict.reason}` }
  return {}
}

export async function runBuiltinHooks(event, payload = {}, { cwd, config = {}, now }: any = {}) {
  if (event === 'PreToolUse') return onPreToolUse(payload)
  if (event !== 'UserPromptSubmit' && event !== 'Stop') {
    return event === 'Stop' ? { compacted: [] } : { context: '' }
  }
  try {
    if (event === 'Stop') return await onStop({ cwd, config, now })
    return await onUserPromptSubmit(payload, { cwd, config })
  } catch (error) {
    return event === 'Stop'
      ? { compacted: [], error: error.message }
      : { context: '', error: error.message }
  }
}
