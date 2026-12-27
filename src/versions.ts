// 版本能力：追溯某个提交/文件的具体改动，以及把整个项目或单个文件回退到旧版本。
// git 的调用与输出解析分开：解析与回退计划在 core/assistant/versions.ts，这里只负责执行。

import { spawn } from 'node:child_process'
import path from 'node:path'
import { resolveProject } from '../core/assistant/registry.ts'
import {
  LOG_FORMAT,
  describeRollback,
  parseLog,
  parseNumstat,
  parseStatus,
  planRollback,
} from '../core/assistant/versions.ts'

const MAX_OUTPUT = 20_000

function truncate(text, limit = MAX_OUTPUT) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n\n[... truncated ${value.length - limit} of ${value.length} chars ...]`
}

export function runGit(args, cwd, { timeout = 60_000 }: any = {}) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const child = spawn('git', args, { cwd, windowsHide: true, env: process.env })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      resolve({ ok: false, code: null, stdout, stderr: `git ${args.join(' ')} 超时（${timeout}ms）` })
    }, timeout)

    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', chunk => {
      stderr += chunk.toString()
    })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: false, code: null, stdout, stderr: `git 不可用：${error.message}` })
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: code === 0, code, stdout, stderr: stderr.trim() })
    })
  })
}

export async function repoRoot(cwd) {
  const result: any = await runGit(['rev-parse', '--show-toplevel'], cwd)
  return result.ok ? result.stdout.trim() : null
}

export async function gitStatus(cwd) {
  const result: any = await runGit(['status', '--porcelain'], cwd)
  if (!result.ok) return { ok: false, entries: [], error: result.stderr }
  const entries = parseStatus(result.stdout)
  return { ok: true, entries, dirty: entries.length > 0 }
}

export async function gitLog(cwd, { limit = 20, file = '' }: any = {}) {
  const args = ['log', `--max-count=${Math.max(1, Math.min(Number(limit) || 20, 200))}`, `--pretty=format:${LOG_FORMAT}`]
  if (file) args.push('--', file)
  const result: any = await runGit(args, cwd)
  if (!result.ok) return { ok: false, commits: [], error: result.stderr }
  return { ok: true, commits: parseLog(result.stdout) }
}

export async function gitShow(cwd, { rev, file = '' }) {
  const stat: any = await runGit(['show', '--numstat', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e', rev], cwd)
  if (!stat.ok) return { ok: false, error: stat.stderr }
  const [meta = '', ...numstat] = stat.stdout.split('\n')
  const commits = parseLog(meta)
  const diff: any = await runGit(['show', '--format=', ...(file ? [rev, '--', file] : [rev])], cwd)
  return {
    ok: true,
    commit: commits[0] ?? null,
    files: parseNumstat(numstat.join('\n')),
    diff: truncate(diff.ok ? diff.stdout : ''),
    diffError: diff.ok ? null : diff.stderr,
  }
}

export async function gitRevExists(cwd, rev) {
  const result: any = await runGit(['rev-parse', '--verify', `${rev}^{commit}`], cwd)
  return result.ok ? result.stdout.trim() : null
}

function rollbackStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

// 计划里的命令逐条执行；中途失败就停，并把已经做过的步骤告诉调用方，方便用户补救。
export async function executeRollback(cwd, plan) {
  const done = []
  for (const args of plan.commands) {
    const result: any = await runGit(args, cwd)
    if (!result.ok) {
      return { ok: false, done, failed: args, error: result.stderr || `git ${args.join(' ')} 失败` }
    }
    done.push(args)
  }
  return { ok: true, done }
}

function targetFor(ctx, input) {
  const wanted = String(input?.project ?? '').trim()
  const registry = ctx?.assistant?.registry
  if (!wanted) return { name: '', path: ctx.cwd }
  const project = registry ? resolveProject(registry, wanted) : null
  if (!project) {
    throw new Error(`路由表里没有项目 "${wanted}"：先跑 Perceive 看已注册的项目，或在 assistant.json 里加上它`)
  }
  return project
}

async function requireRepo(cwd) {
  const root = await repoRoot(cwd)
  if (!root) throw new Error(`${cwd} 不是 git 仓库：版本追溯与回退需要项目有提交历史`)
  return root
}

export function createVersionTools() {
  return [
    {
      name: 'VersionTrace',
      readOnly: true,
      description:
        'Trace what a project version changed. Without rev it lists recent commits (optionally filtered to one file); with rev it shows that commit\'s changed files and diff. Use it before any rollback to confirm the exact target.',
      input_schema: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'registered project name; defaults to the current workspace' },
          rev: { type: 'string', description: 'commit hash, tag or branch; omit to list recent commits' },
          file: { type: 'string', description: 'restrict to one file path' },
          limit: { type: 'number', description: 'max commits listed, default 20' },
        },
        required: [],
      },
      async run(input, ctx) {
        const project = targetFor(ctx, input)
        const root = await requireRepo(project.path)
        const file = String(input?.file ?? '').trim()

        if (!input?.rev) {
          const log = await gitLog(root, { limit: input?.limit, file })
          if (!log.ok) throw new Error(`读取提交历史失败：${log.error}`)
          if (log.commits.length === 0) {
            return `${project.name || root}：${file ? `文件 ${file} ` : ''}还没有任何提交`
          }
          const lines = log.commits.map(
            commit => `${commit.short}  ${commit.date.slice(0, 19)}  ${commit.author}  ${commit.subject}`,
          )
          return [`${project.name || root} 最近 ${log.commits.length} 个提交${file ? `（${file}）` : ''}：`, ...lines].join('\n')
        }

        const shown = await gitShow(root, { rev: input.rev, file })
        if (!shown.ok) throw new Error(`读取提交 ${input.rev} 失败：${shown.error}`)
        const commit = shown.commit
        const head = commit
          ? `${commit.short}  ${commit.date.slice(0, 19)}  ${commit.author}  ${commit.subject}`
          : String(input.rev)
        const files = shown.files.map(
          item => `  ${item.binary ? 'bin' : `+${item.added}/-${item.deleted}`}  ${item.path}`,
        )
        const body = [head, `改动文件（${shown.files.length}）：`, ...files]
        if (shown.diff.trim()) body.push('', truncate(shown.diff))
        if (shown.diffError) body.push(`(diff 读取失败：${shown.diffError})`)
        return body.join('\n')
      },
    },
    {
      name: 'VersionRollback',
      readOnly: false,
      description:
        'Roll a project back to an earlier commit, either the whole project or a single file. Destructive: requires confirm: true, refuses a dirty working tree unless allow_dirty: true (which stashes first), and records a backup branch before a whole-project rollback so it can be undone.',
      input_schema: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'registered project name; defaults to the current workspace' },
          rev: { type: 'string', description: 'target commit hash, tag or branch' },
          scope: { type: 'string', enum: ['project', 'file'], description: 'project (default) or a single file' },
          file: { type: 'string', description: 'file path, required when scope is file' },
          confirm: { type: 'boolean', description: 'must be true; confirms the target was verified with VersionTrace' },
          allow_dirty: { type: 'boolean', description: 'stash uncommitted changes first instead of refusing' },
        },
        required: ['rev', 'confirm'],
      },
      async run(input, ctx) {
        const project = targetFor(ctx, input)
        const root = await requireRepo(project.path)
        const resolved = await gitRevExists(root, input?.rev)
        if (!resolved) {
          throw new Error(`提交 "${input?.rev}" 在 ${project.name || root} 里找不到：先用 VersionTrace 确认哈希`)
        }
        const status = await gitStatus(root)
        const file = String(input?.file ?? '').trim()
        const plan = planRollback({
          scope: input?.scope,
          rev: resolved,
          file: file && path.isAbsolute(file) ? path.relative(root, file) : file,
          status: status.ok ? status.entries : [],
          confirm: input?.confirm === true,
          allowDirty: input?.allow_dirty === true,
          stamp: rollbackStamp(),
        })
        if (!plan.ok) throw new Error(`${plan.reason}：${plan.hint}`)

        const result = await executeRollback(root, plan)
        if (!result.ok) {
          const done = result.done.map(args => `git ${args.join(' ')}`).join('；')
          throw new Error(
            `回退中断在 git ${result.failed.join(' ')}：${result.error}。已执行：${done || '无'}。请先检查工作区状态再决定怎么补救`,
          )
        }
        return describeRollback(plan, { project: project.name || root })
      },
    },
  ]
}
