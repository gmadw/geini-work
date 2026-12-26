// `geini policy` 子命令：查看生效的护栏规则，或离线检查一段文本会得到什么结论（check-only）。
import path from 'node:path'
import { describePolicyAction } from '../core/policy.ts'
import { POLICY_STAGES } from '../core/policy.ts'
import { checkPolicyText, loadPolicy } from './policy.ts'
import { collectEnvSecretValues } from '../core/tool-output.ts'

function formatRule(rule) {
  const pattern = rule.pattern instanceof RegExp ? `/${rule.pattern.source}/${rule.pattern.flags}` : '（内置脱敏表）'
  const origin = rule.builtin ? '内置' : '自定义'
  return `  - ${rule.id} [${rule.stage} · ${rule.action} · ${origin}] ${rule.reason}\n      ${pattern}`
}

function listPolicy(cwd, json) {
  const loaded = loadPolicy(cwd, { fresh: true })
  if (json) {
    const rules = loaded.rules.map(rule => ({
      id: rule.id,
      stage: rule.stage,
      action: rule.action,
      reason: rule.reason,
      builtin: rule.builtin === true,
      pattern: rule.pattern instanceof RegExp ? rule.pattern.source : null,
      flags: rule.pattern instanceof RegExp ? rule.pattern.flags : '',
    }))
    process.stdout.write(`${JSON.stringify({ cwd, files: loaded.files, disabled: loaded.disabled, rules, errors: loaded.errors }, null, 2)}\n`)
    return 0
  }
  const customRules = loaded.rules.filter(rule => !rule.builtin)
  const builtinRules = loaded.rules.filter(rule => rule.builtin)
  process.stdout.write(`护栏策略（check-only）· ${loaded.rules.length} 条生效规则\n`)
  process.stdout.write(`内置规则（${builtinRules.length} 条）：\n${builtinRules.map(formatRule).join('\n')}\n`)
  process.stdout.write(`自定义规则（${customRules.length} 条）：\n${customRules.length ? customRules.map(formatRule).join('\n') : '  （无）'}\n`)
  process.stdout.write(`策略文件：\n${loaded.files.map(file => `  - ${file}`).join('\n')}\n`)
  if (loaded.disabled.length) process.stdout.write(`已禁用：${loaded.disabled.join('、')}\n`)
  if (loaded.errors.length) {
    process.stdout.write(`配置问题（${loaded.errors.length} 处，坏规则已忽略，内置规则照常生效）：\n${loaded.errors.map(item => `  - ${item}`).join('\n')}\n`)
  }
  return 0
}

function checkPolicy(cwd, opts) {
  const text = opts._.slice(2).join(' ')
  if (!text.trim()) {
    throw new Error('geini policy check 需要要检查的文本：geini policy check "文本" [--stage external|output]')
  }
  const stage = String(opts.stage ?? 'output').trim()
  if (!POLICY_STAGES.includes(stage)) {
    throw new Error(`--stage 无效："${stage}"（只能是 ${POLICY_STAGES.join(' / ')}）`)
  }
  const checked = checkPolicyText(cwd, text, stage, collectEnvSecretValues(process.env))
  const { result } = checked
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ stage, action: result.action, hits: result.hits, content: result.content, changed: result.changed, errors: checked.errors }, null, 2)}\n`)
    return 0
  }
  process.stdout.write(`stage=${stage} · action=${result.action}（${describePolicyAction(result.action)}）\n`)
  for (const hit of result.hits) {
    const matched = hit.match ? `（命中：${hit.match}）` : ''
    process.stdout.write(`  - ${hit.id} [${hit.action}] ${hit.reason}${matched}\n`)
  }
  if (!result.hits.length) process.stdout.write('  未命中任何规则\n')
  if (result.changed) process.stdout.write(`改写后的内容：\n${result.content}\n`)
  if (checked.errors.length) {
    process.stdout.write(`配置问题（${checked.errors.length} 处，坏规则已忽略）：\n${checked.errors.map(item => `  - ${item}`).join('\n')}\n`)
  }
  return 0
}

export async function runPolicyCommand(opts) {
  const action = opts._[1] ?? 'list'
  const cwd = opts.cwd ? path.resolve(String(opts.cwd)) : process.cwd()
  if (action === 'list') return listPolicy(cwd, opts.json === true)
  if (action === 'check') return checkPolicy(cwd, opts)
  throw new Error(`未知 policy 子命令 "${action}"：支持 list / check`)
}