// AI生成
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, stat } from 'node:fs/promises'
import { runAcpRunner } from './acp-stdio-client.ts'
import { resolveInside } from './path-guard.ts'
import {
  aggregateVerdicts,
  assessEvidenceAuthenticity,
  assignRunners,
  chooseBackend,
  diffStatus,
  mapLimit,
  normalizeVerifyInput,
  parseVerdict,
  renderVerifyReport,
  verifierPrompt,
} from '../core/verify.ts'
import { runAspectVerifiers } from './aspect-verifiers.ts'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 180_000
const MAX_TIMEOUT_MS = 900_000
const MAX_CONCURRENCY = 4
const MAX_EVIDENCE_FILE_BYTES = 5 * 1024 * 1024

// 读取证据引用的工作区内文件用于核对 quote；任何读取/越界失败都记为 null（核对时算不匹配）。
async function loadEvidenceFileContents(cwd, evidence) {
  const map = new Map()
  const files = [...new Set((evidence ?? []).map(entry => entry?.file).filter(Boolean))]
  for (const name of files) {
    let content = null
    try {
      const target = await resolveInside(cwd, name)
      const info = await stat(target)
      if (info.isFile() && info.size <= MAX_EVIDENCE_FILE_BYTES) content = await readFile(target, 'utf8')
    } catch {
      // 文件不存在、越界或读取失败都保留 null，由 assessEvidenceAuthenticity 判为不匹配。
    }
    map.set(name, content)
  }
  return map
}

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isInteger(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

// 验证只读：用 git status 的前后快照发现“验证者自己动了现场”。
// 非 git 目录返回 ok:false：报告里明确写出“没法比对”，而不是假装没变化。
async function gitSnapshot(cwd) {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
      cwd,
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    return { ok: true, text: stdout }
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

export function createVerifyTool({ runners = [], runAcp = runAcpRunner, snapshot = gitSnapshot, aspectRunner = runAspectVerifiers }: any = {}) {
  const enabled = runners.filter(runner => runner.enabled)
  const names = enabled.map(runner => runner.name)
  const byName = new Map(enabled.map(runner => [runner.name, runner]))
  const runnerLine = names.length
    ? `Configured ACP runners: ${names.join(', ')}.`
    : 'No ACP runner is configured; checks fall back to Task sub-agents.'

  return {
    name: 'Verify',
    readOnly: true,
    description:
      'Delegate independent verification and get back a structured verdict per check. '
      + 'The tool never writes: ACP runners are forced to autoApprove=false with reads confined to the check directory, '
      + 'and Task children run in plan mode. Independent checks run in parallel, and ACP runners are spread round-robin. '
      + 'By default it only reads files; aspectVerifiers can additionally run acceptance_commands through the host permission gate. '
      + runnerLine,
    input_schema: {
      type: 'object',
      properties: {
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'short id used in the report; defaults to v1, v2 …' },
              claim: { type: 'string', description: 'what must be proven, as a falsifiable statement' },
              how: { type: 'string', description: 'where or how to look (files, symbols, expected behavior)' },
              expect: { type: 'string', description: 'what the evidence should show if the claim holds' },
              cwd: { type: 'string', description: 'directory to verify in; must stay inside the workspace' },
              files: { type: 'array', items: { type: 'string' }, description: 'paths worth reading first' },
            },
            required: ['claim'],
          },
        },
        acceptance_commands: {
          type: 'array', items: { type: 'string' },
          description: 'aspectVerifiers 开启时执行的测试/lint/构建命令；经宿主权限闸门运行',
        },
        backend: {
          type: 'string',
          enum: ['auto', 'acp', 'task'],
          description: 'auto prefers ACP, then Task; task forces sub-agents',
        },
        agent: { type: 'string', description: 'use this ACP runner for every check instead of round-robin' },
        concurrency: { type: 'number', description: `parallel checks, 1-${MAX_CONCURRENCY} (default 3)` },
        timeout: { type: 'number', description: 'per-check timeout in milliseconds (default 180000)' },
      },
      required: ['checks'],
    },
    run: async (input, ctx) => {
      const root = ctx?.cwd
      if (!root) throw new Error('Verify 需要工作区目录：当前上下文没有 cwd')
      const options = input ?? {}

      const { checks, errors } = normalizeVerifyInput(options)
      if (errors.length) throw new Error(`Verify 计划有误：\n${errors.join('\n')}`)

      const resolved = []
      for (const check of checks) {
        let cwd
        try {
          cwd = await resolveInside(root, check.cwd || '.')
        } catch (error) {
          throw new Error(`检查 "${check.id}" 的 cwd 不合法：${error.message}`)
        }
        const info = await stat(cwd).catch(() => null)
        if (!info?.isDirectory()) {
          throw new Error(`检查 "${check.id}" 的 cwd 不是目录：${check.cwd || '.'}`)
        }
        resolved.push({ ...check, cwd })
      }

      const requested = String(options.backend ?? 'auto').toLowerCase()
      if (!['auto', 'acp', 'task'].includes(requested)) {
        throw new Error(`backend 只能是 auto / acp / task，收到 "${requested}"`)
      }
      const hasTask = typeof ctx?.spawnSubAgent === 'function'
      const choice = chooseBackend({ requested, runnerNames: names, hasTask })
      if (!choice.backend) throw new Error(`没有可用的验证后端：${choice.reason}`)

      let usableRunners = names
      if (options.agent !== undefined && options.agent !== null && String(options.agent).trim()) {
        if (choice.backend !== 'acp') throw new Error('agent 只用于 ACP 后端；Task 后端不需要指定 agent')
        const wanted = String(options.agent).trim()
        const runner: any = byName.get(wanted)
        if (!runner) {
          throw new Error(`没有启用名为 "${wanted}" 的 ACP runner${names.length ? `（可用：${names.join(', ')}）` : '（配置里一个都没有）'}`)
        }
        usableRunners = [runner.name]
      }

      const assignments = choice.backend === 'acp'
        ? assignRunners(usableRunners, resolved.length)
        : resolved.map(() => null)
      const concurrency = clampInt(options.concurrency, 3, 1, MAX_CONCURRENCY)
      const timeoutMs = clampInt(options.timeout, DEFAULT_TIMEOUT_MS, 5_000, MAX_TIMEOUT_MS)

      // 只读后端也要留快照：外部 agent 与 Task 子代理都有自己的工具/子进程，模型或钩子行为不受单条协议字段绝对保证。
      const before = new Map()
      if (typeof snapshot === 'function') {
        for (const cwd of new Set(resolved.map(check => check.cwd))) {
          before.set(cwd, await snapshot(cwd))
        }
      }

      const startedAt = Date.now()
      const results = await mapLimit(resolved, concurrency, async (check, index) => {
        const checkStarted = Date.now()
        const runnerName = assignments[index]
        const prompt = verifierPrompt(check, { cwd: check.cwd, canRun: false })
        try {
          let text = ''
          let blocked = []
          if (choice.backend === 'acp') {
            const runner = byName.get(runnerName)
            if (!runner) throw new Error(`runner "${runnerName}" 不在配置里`)
            const outcome = await runAcp(runner, prompt, {
              cwd: check.cwd,
              timeoutMs,
              readOnly: true,
              autoApprove: false,
              allowedRoots: [check.cwd],
            })
            text = outcome?.text ?? ''
            blocked = Array.isArray(outcome?.blocked) ? outcome.blocked : []
          } else {
            text = await ctx.spawnSubAgent({
              description: `verify:${check.id}`,
              prompt,
              mode: 'plan',
            })
          }

          const parsed = parseVerdict(text)
          let verdict = parsed.verdict
          let note = parsed.note ?? ''
          // parseVerdict 只查 evidence 非空，这里进一步到磁盘核对 file/quote 真伪：
          // 引用不存在的文件或编造原文的 pass 一律降级 unknown，防止验证者“写个像真的引用”混过闸门。
          if (verdict === 'pass') {
            const fileContents = await loadEvidenceFileContents(check.cwd, parsed.evidence)
            const authenticity = assessEvidenceAuthenticity(parsed.evidence, fileContents)
            if (!authenticity.ok) {
              verdict = 'unknown'
              note = [note, authenticity.reason].filter(Boolean).join('；')
            }
          }
          // 验证者试图做被只读策略拒绝的动作：即使它给出了 pass，也说明证据来源不可信。
          if (verdict === 'pass' && blocked.length > 0) {
            verdict = 'unknown'
          }
          if (blocked.length > 0) {
            note = [note, `验证者尝试了被只读策略拒绝的操作（${blocked[0]?.kind ?? 'unknown'}），证据不可信`].filter(Boolean).join('；')
          }
          return {
            ...check,
            verdict,
            summary: parsed.summary ?? '',
            evidence: parsed.evidence ?? [],
            commands: parsed.commands ?? [],
            changedFiles: parsed.changedFiles ?? [],
            note,
            backend: choice.backend,
            agent: runnerName,
            durationMs: Date.now() - checkStarted,
            blocked,
            contaminated: false,
          }
        } catch (error) {
          return {
            ...check,
            verdict: 'unknown',
            summary: '',
            evidence: [],
            commands: [],
            changedFiles: [],
            note: `验证失败：${error.message}`,
            backend: choice.backend,
            agent: runnerName,
            durationMs: Date.now() - checkStarted,
            blocked: [],
            contaminated: false,
            error: error.message,
          }
        }
      })

      if (typeof snapshot === 'function') {
        for (const cwd of new Set(resolved.map(check => check.cwd))) {
          const first = before.get(cwd)
          if (!first?.ok) {
            for (const result of results) {
              if (result.cwd !== cwd) continue
              result.note = [result.note, '该目录不是 git 仓库，无法比对验证前后的现场变化'].filter(Boolean).join('；')
            }
            continue
          }
          const second = await snapshot(cwd)
          if (!second?.ok) {
            for (const result of results) {
              if (result.cwd !== cwd) continue
              result.note = [result.note, '验证后的 git 快照失败，无法确认现场是否被改动'].filter(Boolean).join('；')
            }
            continue
          }
          const diff = diffStatus(first.text, second.text)
          if (!diff.changed) continue
          const changed = diff.added.length + diff.removed.length
          for (const result of results) {
            if (result.cwd !== cwd) continue
            result.verdict = 'unknown'
            result.contaminated = true
            result.note = `验证期间工作区发生变化（${changed} 处），证据作废`
          }
        }
      }

      if (ctx?.config?.aspectVerifiers === true) {
        for (const result of results) {
          await aspectRunner({ ctx, check: result, result, commands: options.acceptance_commands ?? [], snapshot })
        }
      }
      const overall = aggregateVerdicts(results)
      const durationMs = Date.now() - startedAt
      const report = renderVerifyReport({ overall, backend: choice.backend, results, durationMs })

      try {
        await ctx?.logLedger?.('verification', {
          backend: choice.backend,
          overall,
          concurrency,
          timeoutMs,
          durationMs,
          checks: results.map(result => ({
            id: result.id,
            verdict: result.verdict,
            agent: result.agent,
            contaminated: result.contaminated === true,
            aspects: result.aspects ? Object.fromEntries(Object.entries(result.aspects).map(([name, aspect]: any) => [name, aspect.verdict])) : null,
            evidence: result.evidence.length,
            error: result.error ?? '',
          })),
        })
      } catch {
        // 账本写失败不该让已经拿到的验证结论丢失。
      }

      return report
    },
  }
}
