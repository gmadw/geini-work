// 内置记忆钩子：不读 hooks.json，外部配置无法关闭或替换，只能由配置开关关闭。
// 只做两件事：用户显式说"记住"时写一条记忆；回合结束时确定性压缩。
// 任何失败都只作为旁路信息返回，绝不抛错、绝不阻断提问。

import { extractMemoryDirective, normalizeScope } from '../core/memory.ts'
import { guardToolUse } from '../core/guard.ts'
import { validateMemoryText } from '../core/insights/guards.ts'
import { compactMemory } from './memory.ts'
import { commitMemoryAdd } from './memory-write.ts'

const SCOPES = ['project', 'global']

function scopeLabel(scope) {
  return scope === 'global' ? '全局' : '项目'
}

async function onUserPromptSubmit(payload, { cwd, config }) {
  if (config.memoryAutoWrite === false) return { context: '' }
  const directive = extractMemoryDirective(payload?.prompt)
  if (!directive) return { context: '' }

  const check = validateMemoryText(directive.text)
  if (!check.ok) return { context: '', skipped: { reason: check.reason } }

  const scope = normalizeScope(directive.scope)
  // 用户刚刚显式说了“记住”：来源是 user_direct（trusted-user），冲突时允许按领域策略直接取代旧条。
  const result = await commitMemoryAdd(cwd, check.text, {
    scope,
    source: 'user_direct',
    sourceRef: 'builtin-hook:user-prompt',
    checkForgotten: false,
    onDuplicate: 'skip',
    onForgotten: 'skip',
    recordEvidenceOnAdd: false,
    recordEvidenceOnDuplicate: false,
  })
  if (!result.written) {
    if (result.reason === 'duplicate') {
      return {
        context: `[内置记忆钩子] 已有等价记忆（${scopeLabel(result.duplicateScope)} #${result.index}），未重复写入`,
      }
    }
    if (result.reason === 'conflict') {
      const pairs = (result.conflicts ?? []).map(item => `[${item.scope}] ${item.text}`).join('；')
      return { context: `[内置记忆钩子] 与现有记忆冲突未写入：${pairs}（已加入候选队列待裁决）`, skipped: { reason: 'conflict' } }
    }
    return { context: '', skipped: { reason: 'forgotten' } }
  }
  const superseded = result.superseded?.length ? `；已取代旧记忆：${result.superseded.join('；')}` : ''
  return {
    context: `[内置记忆钩子] 已写入${scopeLabel(result.scope)}记忆 #${result.index}：${result.text}${superseded}`,
    write: { scope: result.scope, index: result.index, chars: result.text.length, ...(result.superseded?.length ? { superseded: result.superseded } : {}) },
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
