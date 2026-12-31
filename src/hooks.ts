import { spawn } from 'node:child_process'
import path from 'node:path'
import { createBoundedOutput, terminateProcessTree } from './process-utils.ts'
import { geiniPath } from './config.ts'
import { readJsonText } from './text-file.ts'
import { detectShell } from './shell-runtime.ts'

export const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']

function matches(matcher, toolName) {
  if (!matcher || matcher === '*') return true
  if (toolName === undefined) return true
  return matcher === toolName
}

function runOne(entry, payload, cwd, timeout) {
  return new Promise(resolve => {
    const isWin = process.platform === 'win32'
    const child = isWin
      ? spawn(entry.command, { cwd: entry.cwd ?? cwd, env: process.env, windowsHide: true, shell: true })
      : spawn(detectShell().command, ['-c', entry.command], { cwd: entry.cwd ?? cwd, env: process.env, windowsHide: true, detached: true })

    const stdout = createBoundedOutput()
    const stderr = createBoundedOutput()
    let settled = false
    let timedOut = false

    const finish = (extra: any = {}) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut) extra = { ...extra, exitCode: -1, stderr: `${stderr.text}\n[hook timed out after ${timeout}ms]`.trim() }
      let decision = null
      const trimmed = stdout.text.trim()
      if (trimmed.startsWith('{')) {
        try {
          decision = JSON.parse(trimmed)
        } catch {
          decision = null
        }
      }
      resolve({
        command: entry.command,
        exitCode: extra.exitCode ?? -1,
        stdout: stdout.text,
        stderr: stderr.text,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        decision,
        ...extra,
      })
    }

    child.stdout.on('data', d => stdout.add(d))
    child.stderr.on('data', d => stderr.add(d))
    child.on('error', error => finish({ exitCode: -1, stderr: stderr.text ? `${stderr.text}\n${error.message}` : error.message }))
    child.on('close', code => finish({ exitCode: code ?? -1 }))

    const timer = setTimeout(() => {
      timedOut = true
      terminateProcessTree(child)
      child.once('close', () => finish())
      const fallback = setTimeout(() => {
        terminateProcessTree(child)
        child.stdin?.destroy()
        finish()
      }, 1000)
      fallback.unref()
    }, timeout)

    try {
      child.stdin.end(JSON.stringify(payload))
    } catch {
    }
  })
}

// 钩子能开启的只有本机已声明的技能 / MCP（hooks.json 是用户自己写的配置，信任级别与 Extensions 工具一致）。
function namesOf(value) {
  if (!Array.isArray(value)) return []
  return value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
}

// setTimeout 对 0、负数、NaN、超过 2^31-1 的值都会立即触发；手写配置写错不该把钩子直接秒杀。
function validTimeout(value, fallback) {
  const n = Number(value)
  if (Number.isFinite(n) && n >= 1 && n <= 2_147_483_647) return Math.trunc(n)
  return fallback
}

export async function runHooks(entries, payload, { cwd, timeout = 10_000 }: any = {}) {
  const effectiveTimeout = validTimeout(timeout, 10_000)
  const enable = { mcp: [], skills: [] }
  if (!entries || entries.length === 0) return { blocked: false, ask: false, results: [], context: '', enable, replaceOutput: null }

  const applicable = entries.filter(entry => matches(entry.matcher, payload.tool_name))
  const results = []
  let blocked = false
  let blockReason = ''
  let ask = false
  let askReason = ''
  const contexts = []
  let replaceOutput = null

  for (const entry of applicable) {
    const result: any = await runOne(entry, payload, cwd, validTimeout(entry.timeout, effectiveTimeout))
    results.push(result)

    const decision = result.decision
    if (decision?.additionalContext) contexts.push(decision.additionalContext)

    const specific = decision?.hookSpecificOutput
    // hookSpecificOutput 是规范位置；顶层同名字段一并接受，容忍手写配置。
    enable.mcp.push(...namesOf(specific?.enableMcp ?? decision?.enableMcp))
    enable.skills.push(...namesOf(specific?.enableSkills ?? decision?.enableSkills))

    // post-execute 的"替换结果"：先到先得，后续钩子看到的是同一个原始结果。
    const replaced = specific?.updatedToolOutput ?? decision?.replaceOutput
    if (typeof replaced === 'string' && replaceOutput === null) replaceOutput = replaced

    const permission = specific?.permissionDecision ?? decision?.permissionDecision
    if (permission === 'ask') {
      ask = true
      askReason = specific?.permissionDecisionReason ?? decision?.permissionDecisionReason ?? 'Hook requires confirmation'
    }

    if (decision?.decision === 'block') {
      blocked = true
      blockReason = decision.reason || 'Blocked by hook'
      break
    }
    if (result.exitCode === 2) {
      blocked = true
      blockReason = (result.stderr || '').trim() || 'Blocked by hook'
      break
    }
  }

  return { blocked, reason: blockReason, ask, askReason, results, context: contexts.join('\n\n'), enable, replaceOutput }
}

export async function loadHooks() {
  const file = geiniPath('hooks.json')
  let raw
  try {
    raw = await readJsonText(file)
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid hooks config: expected a JSON object')
  }
  const normalized = {}
  for (const event of EVENTS) {
    const list = parsed[event]
    if (!Array.isArray(list)) continue
    normalized[event] = list
      .filter(item => item && typeof item.command === 'string')
      .map(item => ({ matcher: item.matcher, command: item.command, timeout: item.timeout }))
  }
  return normalized
}

export function mergeHooks(...sets: any[]) {
  const merged: any = {}
  for (const set of sets) {
    if (!set) continue
    for (const [event, entries] of Object.entries(set as Record<string, any>)) {
      merged[event] = [...(merged[event] ?? []), ...entries]
    }
  }
  return merged
}
