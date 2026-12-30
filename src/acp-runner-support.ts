// ACP runner 客户端的纯工具函数：用量归一、权限候选选择、fs 读取切片与退出信息脱敏。
// 独立成模块让 src/acp-stdio-client.ts 保持在文件规模守卫以内，同时便于单测。

import { readFile } from 'node:fs/promises'
import { redactSecrets } from '../core/insights/guards.ts'

export class AcpRunnerError extends Error {
  declare code: any
  declare stderr: any

  constructor(message, { code = null, stderr = '' }: any = {}) {
    super(message)
    this.name = 'AcpRunnerError'
    this.code = code
    // stderr 可能带 API key / token：写入错误对象前先脱敏，防止随工具结果落进会话 JSONL。
    this.stderr = redactSecrets(stderr)
  }
}

// 把 ACP 事件里可能出现的 usage 字段归一成宿主账本/看板格式；认不出或没有数值时返回 null（绝不伪造 0）。
export function normalizeAcpUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const pick = (...keys) => {
    for (const key of keys) {
      const value = Number(raw[key])
      if (Number.isFinite(value) && value >= 0) return Math.floor(value)
    }
    return null
  }
  const inputTokens = pick('inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens')
  const outputTokens = pick('outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens')
  let totalTokens = pick('totalTokens', 'total_tokens')
  if (totalTokens === null && (inputTokens !== null || outputTokens !== null)) {
    totalTokens = (inputTokens ?? 0) + (outputTokens ?? 0)
  }
  const cachedReadTokens = pick('cachedReadTokens', 'cached_read_tokens', 'cacheReadTokens')
  // 费用允许小数（如 $0.01），不能像 token 计数那样取整成 0。
  let cost = null
  for (const key of ['costUsd', 'costUSD', 'cost']) {
    const value = Number(raw[key])
    if (Number.isFinite(value) && value >= 0) { cost = value; break }
  }
  if (inputTokens === null && outputTokens === null && totalTokens === null && cachedReadTokens === null && cost === null) return null
  return {
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
    ...(totalTokens !== null ? { totalTokens } : {}),
    ...(cachedReadTokens !== null ? { cachedReadTokens } : {}),
    ...(cost !== null ? { costUsd: cost } : {}),
  }
}

// 协议只接受「选中某个选项」；没有可用选项时返回 cancelled，绝不替用户做决定。
// autoApprove 也只选 allow_once（本次授权）；只有 allow_always 时退回拒绝，不替用户做持久/连坐授权。
export function selectRunnerPermissionOutcome(params, { readOnly = false, autoApprove = false }: any = {}) {
  const options = Array.isArray(params?.options) ? params.options : []
  const reject = options.find(item => item?.kind === 'reject_once')
    ?? options.find(item => String(item?.kind ?? '').startsWith('reject'))
  const rejected = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' }
  if (readOnly || !autoApprove) return rejected
  const once = options.find(item => item?.kind === 'allow_once')
  return once ? { outcome: 'selected', optionId: once.optionId } : rejected
}

export async function readRunnerTextFile(target, line, limit) {
  if (!target) throw new Error('fs/read_text_file 缺少 path')
  const raw = await readFile(target, 'utf8')
  if (line === undefined && limit === undefined) return raw
  const lines = raw.split('\n')
  const start = Math.max(0, (Number(line) || 1) - 1)
  const end = limit === undefined ? lines.length : start + Number(limit)
  return lines.slice(start, end).join('\n')
}

export function runnerExitInfoText(info, stderrTail) {
  const clean = redactSecrets(stderrTail ?? '')
  const parts = []
  if (info?.error) parts.push(`启动失败：${redactSecrets(info.error.message)}`)
  else if (info && info.code !== null) parts.push(`进程退出码 ${info.code}`)
  else if (info) parts.push('进程已退出')
  if (clean.trim()) parts.push(`stderr 末尾：${clean.trim().split('\n').slice(-3).join(' | ')}`)
  return parts.length ? `（${parts.join('；')}）` : ''
}
