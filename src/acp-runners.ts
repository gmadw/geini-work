import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { DEFAULT_RUNNER_TIMEOUT_MS } from './acp-stdio-client.ts'
import { withFileLock } from './cron-lock.ts'

const RUNNER_KEYS = ['command', 'args', 'env', 'cwd', 'timeoutMs', 'autoApprove', 'enabled', 'description']

export function acpRunnersFile() {
  return process.env.GEINI_ACP_RUNNERS || geiniPath('acp_runners.json')
}

export function defaultOctopRunnersFile() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  return process.env.GEINI_OCTOP_RUNNERS
    ? process.env.GEINI_OCTOP_RUNNERS
    : path.join(home, '.octop', 'agents', 'main', 'acp_runners.json')
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeRunner(name, raw) {
  const id = String(name ?? '').trim()
  if (!id) throw new Error('runner 名字不能为空')
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`runner 名字 "${id}" 只能包含字母、数字、点、下划线和短横线`)
  if (!isPlainObject(raw)) throw new Error(`runner "${id}" 的配置必须是对象`)

  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (!command) throw new Error(`runner "${id}" 缺少 command`)

  const args = raw.args === undefined ? [] : raw.args
  if (!Array.isArray(args) || args.some(item => typeof item !== 'string')) {
    throw new Error(`runner "${id}" 的 args 必须是字符串数组`)
  }

  const env = raw.env === undefined ? {} : raw.env
  if (!isPlainObject(env)) throw new Error(`runner "${id}" 的 env 必须是对象`)
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') throw new Error(`runner "${id}" 的环境变量 ${key} 必须是字符串`)
  }

  const cwd = raw.cwd === undefined || raw.cwd === null ? null : String(raw.cwd)
  const timeoutMs = raw.timeoutMs === undefined ? DEFAULT_RUNNER_TIMEOUT_MS : Number(raw.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`runner "${id}" 的 timeoutMs 必须是正整数`)
  }

  return {
    name: id,
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    command,
    args: [...args],
    env: { ...env },
    cwd,
    timeoutMs,
    // 远端 agent 写文件/执行命令前会问客户端；默认拒绝，需要时逐个 runner 显式放开。
    autoApprove: raw.autoApprove === true,
    description: typeof raw.description === 'string' ? raw.description : '',
  }
}

function pickRunnerFields(runner) {
  const out = { enabled: runner.enabled }
  for (const key of RUNNER_KEYS) {
    if (key === 'enabled') continue
    const value = runner[key]
    if (key === 'cwd' && value === null) continue
    out[key] = value
  }
  return out
}

function parseRunnerFile(raw, file) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`ACP runner 配置 ${file} 不是有效的 JSON：${error.message}`)
  }
  if (!isPlainObject(parsed)) throw new Error(`ACP runner 配置 ${file} 必须是 JSON 对象`)
  // 兼容 Octop 的 acp_runners.json：两者都是 { runners: { name: {...} } }。
  const source = parsed.runners === undefined ? parsed : { runners: parsed.runners }
  if (!isPlainObject(source.runners)) throw new Error(`ACP runner 配置 ${file} 缺少 runners 对象`)
  return source.runners
}

export async function loadAcpRunners({ file = acpRunnersFile() }: any = {}) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { file, exists: false, runners: [] }
    throw new Error(`无法读取 ACP runner 配置 ${file}：${error.message}`)
  }
  const entries = parseRunnerFile(raw, file)
  const runners = []
  for (const [name, value] of Object.entries(entries)) {
    runners.push(normalizeRunner(name, value))
  }
  return { file, exists: true, runners }
}

export async function saveAcpRunners(runners, { file = acpRunnersFile() }: any = {}) {
  // 用 null 原型对象：名字 "__proto__" 在普通 {} 上会触发原型 setter 被静默丢掉。
  const table = Object.create(null)
  const payload = { runners: table }
  for (const runner of runners) {
    const normalized = normalizeRunner(runner.name, runner)
    table[normalized.name] = pickRunnerFields(normalized)
  }
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temp, file)
        return { file, runners }
      } catch (error) {
        // Windows 杀软或并发读取会短暂锁住目标文件：短重试与 saveCron 对齐。
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)))
      }
    }
  } finally {
    await rm(temp, { force: true }).catch(() => {
      // 已 rename 成功时 temp 不存在；清理失败不影响已落盘的配置。
    })
  }
}

async function loadExistingRunners(file) {
  const loaded = await loadAcpRunners({ file })
  return loaded.exists ? loaded.runners : []
}

export async function importAcpRunners({
  source = defaultOctopRunnersFile(),
  target = acpRunnersFile(),
  names = null,
  merge = true,
}: any = {}) {
  return withFileLock(`${target}.lock`, async () => {
    let raw
    try {
      raw = await readFile(source, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`找不到来源配置 ${source}，请用 --from 指定`)
      throw new Error(`无法读取来源配置 ${source}：${error.message}`)
    }
    const entries = parseRunnerFile(raw, source)
    const wanted = names ? new Set(names.map(name => String(name).trim())) : null
    const existing = merge ? await loadExistingRunners(target) : []

    const byName = new Map(existing.map(runner => [runner.name, runner]))
    const imported = []
    const skipped = []
    for (const [name, value] of Object.entries(entries)) {
      if (wanted && !wanted.has(name)) continue
      let runner
      try {
        runner = normalizeRunner(name, value)
      } catch (error) {
        skipped.push({ name, reason: error.message })
        continue
      }
      byName.set(name, runner)
      imported.push(runner)
    }
    if (imported.length === 0 && skipped.length === 0) {
      throw new Error(wanted ? `来源配置里没有这些 runner：${[...wanted].join(', ')}` : '来源配置里没有任何 runner')
    }

    const runners = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
    await saveAcpRunners(runners, { file: target })
    return { source, target, imported, skipped, runners }
  })
}

export async function removeAcpRunner(name, { file = acpRunnersFile() }: any = {}) {
  return withFileLock(`${file}.lock`, async () => {
    const loaded = await loadAcpRunners({ file })
    const kept = loaded.runners.filter(runner => runner.name !== name)
    if (kept.length === loaded.runners.length) throw new Error(`没有名为 "${name}" 的 runner`)
    await saveAcpRunners(kept, { file })
    return { file, removed: name, runners: kept }
  })
}

export function enabledRunners(runners) {
  return runners.filter(runner => runner.enabled)
}

export function findRunner(runners, name) {
  const runner = runners.find(item => item.name === name)
  if (!runner) {
    const known = runners.map(item => item.name).join(', ')
    throw new Error(`没有名为 "${name}" 的 runner${known ? `（可用：${known}）` : '（配置里一个都没有）'}`)
  }
  if (!runner.enabled) throw new Error(`runner "${name}" 已禁用（enabled: false）`)
  return runner
}
