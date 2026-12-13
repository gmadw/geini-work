
// git 只读检视：status / log / diff / show / blame。
// 全部走 execFile + 参数数组，不拼 shell 字符串，因此不存在命令注入面。

import { execFile } from 'node:child_process'
import { startServer, defineTool, text } from './_lib/server.mjs'
import { gitArgs } from '../src/git-args.js'
import { requireString, optionalString, optionalInt, optionalBool } from './_lib/args.mjs'

const MAX_BUFFER = 8 * 1024 * 1024
const TIMEOUT_MS = 20_000

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      gitArgs(cwd, args),
      { cwd, maxBuffer: MAX_BUFFER, timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message).trim()
          reject(new Error(`git ${args[0]} 失败：${detail || error.message}`))
          return
        }
        resolve(String(stdout))
      },
    )
  })
}

async function repoRoot(cwd) {
  const out = await git(['rev-parse', '--show-toplevel'], cwd)
  return out.trim()
}

const tools = [
  defineTool({
    name: 'status',
    description: '工作区状态：当前分支、领先/落后，以及已暂存/未暂存/未跟踪的文件清单。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '只看某个路径下的改动（可选）' },
      },
    },
    run: async args => {
      const cwd = process.cwd()
      const scope = optionalString(args, 'path')
      const porcelain = await git(
        ['status', '--porcelain=v1', '--branch', ...(scope ? ['--', scope] : [])],
        cwd,
      )
      const lines = porcelain.split('\n').filter(Boolean)
      const header = lines.find(line => line.startsWith('##'))
      const entries = lines.filter(line => !line.startsWith('##'))
      const staged = entries.filter(line => line[0] !== ' ' && line[0] !== '?')
      const unstaged = entries.filter(line => line[1] !== ' ' && line[1] !== '?')
      const untracked = entries.filter(line => line.startsWith('??'))
      // --branch 头已经带了分支与 upstream 关系；空仓库没有 HEAD 时它写成 "No commits yet on main"。
      const out = [
        `branch: ${header ? header.slice(3) : '(unknown)'}`,
        `staged: ${staged.length}, unstaged: ${unstaged.length}, untracked: ${untracked.length}`,
        '',
        ...entries.map(line => `${line.slice(0, 2)}  ${line.slice(3)}`),
      ]
      return text(out.join('\n'))
    },
  }),

  defineTool({
    name: 'log',
    description: '提交历史。默认 20 条，按时间倒序；可按路径、作者、条数过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '条数，默认 20，最大 500' },
        path: { type: 'string', description: '只看某个路径的提交' },
        author: { type: 'string', description: '按作者过滤（子串匹配）' },
        since: { type: 'string', description: '起始时间，如 2026-01-01 或 "2 weeks ago"' },
        stat: { type: 'boolean', description: '附带每个提交的文件增删统计' },
      },
    },
    run: async args => {
      const cwd = process.cwd()
      const limit = optionalInt(args, 'limit', 20, { min: 1, max: 500 })
      const scope = optionalString(args, 'path')
      const author = optionalString(args, 'author')
      const since = optionalString(args, 'since')
      const stat = optionalBool(args, 'stat')
      const argv = [
        'log',
        `--max-count=${limit}`,
        '--date=short',
        '--pretty=format:%h %ad %an  %s',
        ...(stat ? ['--stat'] : []),
        ...(author ? [`--author=${author}`] : []),
        ...(since ? [`--since=${since}`] : []),
        ...(scope ? ['--', scope] : []),
      ]
      const out = await git(argv, cwd)
      return text(out.trim() || '(no commits)')
    },
  }),

  defineTool({
    name: 'diff',
    description: '未提交改动（或与某个提交/分支相比）的补丁。可只要统计，不要正文。',
    inputSchema: {
      type: 'object',
      properties: {
        staged: { type: 'boolean', description: '看已暂存的改动（git diff --cached）' },
        base: { type: 'string', description: '对比基准，如 HEAD~3、main、某个 sha' },
        path: { type: 'string', description: '只看某个路径' },
        stat: { type: 'boolean', description: '只要文件级增删统计，不要补丁正文' },
        context: { type: 'integer', description: '上下文行数，默认 3' },
      },
    },
    run: async args => {
      const cwd = process.cwd()
      const staged = optionalBool(args, 'staged')
      const base = optionalString(args, 'base')
      const scope = optionalString(args, 'path')
      const stat = optionalBool(args, 'stat')
      const context = optionalInt(args, 'context', 3, { min: 0, max: 100 })
      const argv = [
        'diff',
        ...(staged ? ['--cached'] : []),
        ...(stat ? ['--stat'] : [`-U${context}`]),
        ...(base ? [base] : []),
        ...(scope ? ['--', scope] : []),
      ]
      const out = await git(argv, cwd)
      return text(out.trim() || '(no changes)')
    },
  }),

  defineTool({
    name: 'show',
    description: '查看某个提交的完整内容（提交信息 + 补丁）。',
    inputSchema: {
      type: 'object',
      properties: {
        rev: { type: 'string', description: '提交引用，如 HEAD、HEAD~2、sha、分支名' },
        stat: { type: 'boolean', description: '只要文件级统计' },
        path: { type: 'string', description: '只看某个路径' },
      },
      required: ['rev'],
    },
    run: async args => {
      const cwd = process.cwd()
      const rev = requireString(args, 'rev', { max: 200 })
      const stat = optionalBool(args, 'stat')
      const scope = optionalString(args, 'path')
      const argv = ['show', ...(stat ? ['--stat'] : []), rev, ...(scope ? ['--', scope] : [])]
      const out = await git(argv, cwd)
      return text(out.trim())
    },
  }),

  defineTool({
    name: 'blame',
    description: '按行标注某文件的最后修改提交，用于定位「这行是谁什么时候改的」。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（相对仓库根）' },
        start: { type: 'integer', description: '起始行（可选）' },
        end: { type: 'integer', description: '结束行（可选）' },
      },
      required: ['path'],
    },
    run: async args => {
      const cwd = process.cwd()
      const target = requireString(args, 'path')
      const start = optionalInt(args, 'start', 0, { min: 0 })
      const end = optionalInt(args, 'end', 0, { min: 0 })
      if (start > 0 && end > 0 && end < start) throw new Error(`end (${end}) 不能小于 start (${start})`)
      const range = start > 0 ? [`-L${start},${end > 0 ? end : start}`] : []
      const out = await git(['blame', '--date=short', ...range, '--', target], cwd)
      return text(out.trim())
    },
  }),

  defineTool({
    name: 'root',
    description: '返回 git 仓库根目录与当前 HEAD，用于确认自己站在哪个仓库里。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const cwd = process.cwd()
      const root = await repoRoot(cwd)
      const head = await git(['rev-parse', 'HEAD'], cwd).catch(() => '(no commits yet)')
      return text(`root: ${root}\nhead: ${head.trim()}`)
    },
  }),
]

startServer({ name: 'geini-git', version: '0.1.0', tools })
