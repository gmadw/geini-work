import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

const WORKTREE_DIR = '.worktrees'
const BRANCH_PREFIX = 'geini/'

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true, env: process.env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => {
      stdout += d.toString()
    })
    child.stderr.on('data', d => {
      stderr += d.toString()
    })
    child.on('error', error => reject(new Error(`git not available: ${error.message}`)))
    child.on('close', code => {
      if (code === 0) resolve(stdout)
      else reject(new Error(`git ${args.join(' ')} failed: ${stderr.trim().slice(0, 400)}`))
    })
  })
}

export async function isGitRepo(cwd) {
  try {
    const out = await runGit(['rev-parse', '--is-inside-work-tree'], cwd)
    return out.trim() === 'true'
  } catch {
    return false
  }
}

export async function repoRoot(cwd) {
  return (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim()
}

export function worktreeTarget(root, name) {
  const safe = String(name ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '-')
  if (!safe || safe === '.' || safe === '..') {
    throw new Error('worktree name must contain letters, digits, dot, dash or underscore')
  }
  const base = path.resolve(root, WORKTREE_DIR)
  const target = path.resolve(base, safe)
  if (!target.startsWith(base + path.sep)) {
    throw new Error('worktree path escapes .worktrees/')
  }
  return { target, safe, branch: `${BRANCH_PREFIX}${safe}` }
}

export async function createWorktree({ cwd, name }) {
  if (!(await isGitRepo(cwd))) {
    throw new Error('not a git repository; run `git init` (or `git worktree` manually) first')
  }
  const root = await repoRoot(cwd)
  const { target, branch, safe } = worktreeTarget(root, name)
  await mkdir(path.dirname(target), { recursive: true })
  await runGit(['worktree', 'add', '-b', branch, target, 'HEAD'], root)
  return { path: target, branch, name: safe, root }
}

export async function listWorktrees({ cwd }) {
  const root = await repoRoot(cwd)
  const out = await runGit(['worktree', 'list', '--porcelain'], root)
  const entries = []
  let current = {}
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current.path) entries.push(current)
      current = { path: line.slice('worktree '.length).trim() }
    } else if (line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim().replace('refs/heads/', '')
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim()
    }
  }
  if (current.path) entries.push(current)
  return { root, entries }
}

export async function removeWorktree({ cwd, name, force = false }) {
  const root = await repoRoot(cwd)
  const { target, branch, safe } = worktreeTarget(root, name)
  await runGit(['worktree', 'remove', ...(force ? ['--force'] : []), target], root)
  try {
    await runGit(['branch', force ? '-D' : '-d', branch], root)
  } catch {
  }
  return { path: target, branch, name: safe }
}

export function createWorktreeTools() {
  return [
    {
      name: 'EnterWorktree',
      description:
        'Create a git worktree under .worktrees/<name> on branch geini/<name> and switch the working directory to it. Requires a git repository.',
      readOnly: false,
      input_schema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Short worktree name' } },
        required: ['name'],
      },
      run: async (input, ctx) => {
        const worktree = await createWorktree({ cwd: ctx.cwd, name: input.name })
        if (!ctx.worktreeRoot) ctx.worktreeRoot = worktree.root
        ctx.worktree = worktree
        await ctx.setCwd?.(worktree.path)
        return `Entered worktree ${worktree.path} (branch ${worktree.branch})`
      },
    },
    {
      name: 'ExitWorktree',
      description:
        'Remove the current worktree and return to the original repository root. Fails when no worktree is active.',
      readOnly: false,
      input_schema: { type: 'object', properties: {}, required: [] },
      run: async (input, ctx) => {
        if (!ctx.worktree) throw new Error('no active worktree')
        const { name, root } = ctx.worktree
        await removeWorktree({ cwd: root, name })
        await ctx.setCwd?.(root)
        ctx.worktree = null
        return `Exited worktree, back to ${root}`
      },
    },
  ]
}