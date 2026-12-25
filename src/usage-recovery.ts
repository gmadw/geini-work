// 配额恢复时间：账户配额耗尽时记下"什么时候能再来"，重启后据此补偿。
// 只认显式配额（quota / billing / 余额）且给出可信恢复时间的错误；普通 429 限流不记——
// 不知道何时恢复就猜一个时间，只会让下次启动无故停摆。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { projectStateDir } from './config.ts'

// 最长 8 天：再长的"恢复时间"多半是解析错了或厂商随口写的，不能让它把任务冻住一周以上。
export const MAX_RECOVERY_MS = 8 * 24 * 60 * 60_000
const FILE = 'usage-limit.json'

function safeJson(value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function parseDuration(text) {
  const match = String(text).match(/(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?|d|days?)\b/i)
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2].toLowerCase()
  const scale = unit.startsWith('ms') || unit.startsWith('milli')
    ? 1
    : unit.startsWith('s')
      ? 1_000
      : unit.startsWith('m')
        ? 60_000
        : unit.startsWith('h')
          ? 3_600_000
          : 86_400_000
  return value * scale
}

// 从错误文本里找恢复时间：显式 retry-after 秒数、try again in 20s、或一个 ISO 时间戳。
function parseRetryMs(text, now) {
  const after = text.match(/retry[ _-]?after[^0-9]{0,24}(\d+(?:\.\d+)?)/i)
  if (after) return Number(after[1]) * 1_000
  const again = text.match(/(?:try|retry|available|reset)[^\n]{0,40}?\b(?:in|after)\s+([\d.]+\s*(?:ms|milli\w*|s|sec\w*|m|min\w*|h|hour\w*|d|day\w*))/i)
  if (again) return parseDuration(again[1])
  const stamp = text.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/)
  if (stamp) {
    const at = Date.parse(stamp[1])
    if (Number.isFinite(at) && at > now) return at - now
  }
  const epoch = text.match(/"?(?:resets?[ _-]?at|reset_at|recovery_at)"?\s*[:=]\s*(\d{10,13})/i)
  if (epoch) {
    const raw = Number(epoch[1])
    const at = raw > 1e12 ? raw : raw * 1_000
    if (Number.isFinite(at) && at > now) return at - now
  }
  return null
}

// 返回 { recoverAt, waitMs }；不满足"显式配额 + 可信时间"就返回 null。
export function quotaRecoveryAt(error, now = Date.now()) {
  const status = Number(error?.status) || 0
  const text = `${String(error?.message ?? '')}\n${safeJson(error?.body)}`
  if (!/quota|billing|insufficient[ _-]?(?:quota|credit|balance|funds)|配额|余额|欠费|额度/i.test(text)) return null
  if (status && ![402, 403, 429].includes(status)) return null
  const waitMs = parseRetryMs(text, now)
  if (!waitMs || !Number.isFinite(waitMs) || waitMs <= 0) return null
  return { recoverAt: Math.min(now + Math.round(waitMs), now + MAX_RECOVERY_MS), waitMs: Math.round(waitMs) }
}

function fileOf(cwd) {
  return path.join(projectStateDir(cwd), FILE)
}

export async function recordUsageLimit(cwd, { recoverAt, provider = null, model = null, reason = '' }: any = {}) {
  const at = Number(recoverAt)
  if (!Number.isFinite(at) || at <= Date.now()) return null
  const record = {
    recoverAt: at,
    recordedAt: Date.now(),
    provider,
    model,
    reason: String(reason ?? '').slice(0, 500),
  }
  const file = fileOf(cwd)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return record
}

export async function readUsageLimit(cwd) {
  try {
    const parsed = JSON.parse(await readFile(fileOf(cwd), 'utf8'))
    const at = Number(parsed?.recoverAt)
    if (!Number.isFinite(at)) return null
    return { ...parsed, recoverAt: at }
  } catch {
    return null
  }
}

export async function clearUsageLimit(cwd) {
  await rm(fileOf(cwd), { force: true })
}
