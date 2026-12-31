// 护栏策略的宿主适配层：从 ~/.geini/policy.json 与 <cwd>/.geini/policy.json 读自定义规则，
// 合并内置规则并把检查应用到外部工具结果与最终输出。文件按 mtime 缓存，改完策略无需重启。
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { geiniPath } from './config.ts'
import {
  activePolicyRules,
  applyPolicy,
  builtinPolicyRules,
  compilePolicyRules,
  evaluatePreTool,
} from '../core/policy.ts'
import { isExternalContentTool } from '../core/tool-output.ts'

const cache = new Map()

function statKey(file) {
  try {
    const stat = statSync(file)
    return `${file}:${stat.mtimeMs}`
  } catch {
    // 文件不存在或读不到时当作缺失：mtime 缓存键里就是 missing，文件出现后键会变化。
    return `${file}:missing`
  }
}

export function policyFilePaths(cwd) {
  return [geiniPath('policy.json'), path.join(cwd, '.geini', 'policy.json')]
}

// 读盘并缓存。返回 { rules, errors, docs, builtins, disabled }；坏文件不抛错，错误进 errors。
export function loadPolicy(cwd, { fresh = false }: any = {}) {
  const resolved = path.resolve(cwd)
  const files = policyFilePaths(resolved)
  const key = files.map(statKey).join('|')
  const hit = cache.get(resolved)
  if (!fresh && hit?.key === key) return hit.loaded
  const docs = []
  const errors = []
  for (const file of files) {
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      errors.push(`${file}：${error.message}`)
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      errors.push(`${file}：不是合法 JSON（${error.message}）`)
      continue
    }
    const compiled = compilePolicyRules(parsed, { source: file })
    docs.push({ source: file, ...compiled })
    errors.push(...compiled.errors)
  }
  const combined = activePolicyRules(docs)
  for (const id of combined.unknownDisabled) {
    // 禁用一个不存在的规则多半是笔误：必须说出来，否则人以为策略已关而实际还在。
    errors.push(`disabled 里的 "${id}" 不是已知规则 id（内置或自定义里都找不到）`)
  }
  const loaded = {
    rules: combined.rules,
    disabled: combined.disabled,
    errors,
    docs,
    files,
    builtins: builtinPolicyRules(),
  }
  cache.set(resolved, { key, loaded })
  return loaded
}

export function resetPolicyCache() {
  cache.clear()
}

// pre_tool 阶段：在工具执行前按工具名 + 结构化字段（路径 glob、域名/CIDR、命令参数、MCP 工具名）
// 做确定性 allow/ask/deny 裁决。没有 pre_tool 规则时快速返回 allow（不产生账本噪声）。
export function evaluatePreToolPolicy(cwd, { toolName, input, workspace = cwd, secrets = [] }: any = {}) {
  const { rules } = loadPolicy(cwd)
  if (!rules.some(rule => rule?.stage === 'pre_tool')) {
    return { stage: 'pre_tool', action: 'allow', hits: [], matched: false }
  }
  return evaluatePreTool(rules, { toolName, input, cwd: workspace, secrets, platform: process.platform })
}

// 输出侧存在自定义 block 规则时必须缓冲输出：增量帧一旦打印到终端/前端就撤不回，
// 命中 block 后替换正文也不能让被拦截的词提前出现过。仅有 redact/flag 规则时继续流式输出。
export function policyBuffersOutput(cwd) {
  const { rules } = loadPolicy(cwd)
  return rules.some(rule => rule?.stage === 'output' && rule?.action === 'block')
}

// 外部内容（网页 / 搜索 / MCP）命中规则时只提示或改写，block 由核心把正文替换成拒绝说明。
export function applyToolPolicy(cwd, name, content, { secrets = [] }: any = {}) {
  if (typeof content !== 'string' || !content) return { content, hits: [], action: 'pass', changed: false }
  if (!isExternalContentTool(name)) return { content, hits: [], action: 'pass', changed: false }
  const { rules } = loadPolicy(cwd)
  return applyPolicy(rules, content, { stage: 'external', secrets })
}

// 最终输出：逐块检查 assistant 文本（tool_use 输入不在此列，已由工具侧与 guard 管）。
export function applyOutputPolicy(cwd, blocks, secrets = []) {
  const { rules } = loadPolicy(cwd)
  const hits = []
  let action = 'pass'
  let changed = false
  const out = (Array.isArray(blocks) ? blocks : []).map(block => {
    if (block?.type !== 'text' || typeof block.text !== 'string' || !block.text) return block
    const result = applyPolicy(rules, block.text, { stage: 'output', secrets })
    if (!result.hits.length) return block
    hits.push(...result.hits)
    for (const hit of result.hits) {
      if (hit.action === 'block') action = 'block'
      else if (hit.action === 'redact' && action !== 'block') action = 'redact'
      else if (hit.action === 'flag' && action === 'pass') action = 'flag'
    }
    if (result.changed) {
      changed = true
      return { ...block, text: result.content }
    }
    return block
  })
  return { content: changed ? out : blocks, hits, action, changed }
}

// CLI `geini policy check` 的检查入口：不落会话、不改任何文件。
export function checkPolicyText(cwd, text, stage = 'output', secrets = []) {
  const loaded = loadPolicy(cwd, { fresh: true })
  return { result: applyPolicy(loaded.rules, text, { stage, secrets }), errors: loaded.errors }
}