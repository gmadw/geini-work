#!/usr/bin/env node
// 版本发布脚本：查看、检查、递增、写 CHANGELOG，可选提交并打 v<version> 标签。
// 用法见 --help；文件名不带 .js 后缀以外的约定与 scripts/ 下其他脚本一致。

import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  PROJECT_ROOT,
  bumpProjectVersion,
  checkVersionConsistency,
  createReleaseTag,
  getAppInfo,
  versionLine,
} from '../src/version.js'
import { RELEASE_TYPES, formatDate } from '../core/version.js'

const HELP = `geini 版本号管理

用法：
  node scripts/version.mjs                        显示当前版本
  node scripts/version.mjs --check                检查 package.json 与 CHANGELOG.md 是否一致
  node scripts/version.mjs <release> [选项]       递增版本号并写入 CHANGELOG.md
  node scripts/version.mjs --set <x.y.z> [选项]   指定目标版本号（必须高于当前版本）

release 类型：${RELEASE_TYPES.join(' | ')}

选项：
  --set <x.y.z>           指定精确版本号
  --prerelease-id <id>    预发布标识，例如 beta
  --notes <text>          新版本的 CHANGELOG 摘要（默认搬走 Unreleased 段落）
  --notes-file <file>     从文件读取摘要
  --date <yyyy-mm-dd>     CHANGELOG 日期（默认今天）
  --dry-run               只显示结果，不写文件、不提交
  --tag                   写文件后执行 git add / commit 并打附注标签 v<version>
  --json                  输出 JSON
  --root <dir>            指定项目根目录（默认当前仓库）
  --help                  显示这份帮助

示例：
  node scripts/version.mjs patch --notes "- 修复退出时偶发报错"
  node scripts/version.mjs minor --dry-run
  node scripts/version.mjs --set 1.0.0 --tag
`

function parseArgs(argv) {
  const opts = { _: [] }
  const takesValue = new Set(['--set', '--prerelease-id', '--notes', '--notes-file', '--date', '--root'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') opts.help = true
    else if (arg === '--check') opts.check = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--tag') opts.tag = true
    else if (arg === '--json') opts.json = true
    else if (takesValue.has(arg)) {
      const value = argv[++i]
      if (value === undefined) throw new Error(`${arg} 需要一个值`)
      if (arg === '--set') opts.set = value
      else if (arg === '--prerelease-id') opts.prereleaseId = value
      else if (arg === '--notes') opts.notes = value
      else if (arg === '--notes-file') opts.notesFile = value
      else if (arg === '--date') opts.date = value
      else if (arg === '--root') opts.root = path.resolve(value)
    } else if (arg.startsWith('-')) {
      throw new Error(`未知选项：${arg}（node scripts/version.mjs --help 查看用法）`)
    } else {
      opts._.push(arg)
    }
  }
  return opts
}

function rootVersion(root) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  return { name: pkg.name, version: pkg.version }
}

function main(argv) {
  const opts = parseArgs(argv)
  if (opts.help) {
    process.stdout.write(HELP)
    return 0
  }
  const root = opts.root ?? PROJECT_ROOT
  const json = opts.json

  if (opts.check) {
    const report = checkVersionConsistency({ root })
    if (json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    } else {
      for (const item of report.checks) {
        process.stdout.write(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}: ${item.detail}\n`)
      }
      process.stdout.write(report.ok ? '版本号检查通过。\n' : '版本号检查未通过。\n')
    }
    return report.ok ? 0 : 1
  }

  const release = opts._[0] ?? null
  if (!release && !opts.set) {
    const info = opts.root ? rootVersion(root) : getAppInfo()
    if (json) process.stdout.write(`${JSON.stringify(info, null, 2)}\n`)
    else process.stdout.write(`${opts.root ? `${info.name} ${info.version}` : versionLine()}\n`)
    return 0
  }
  if (release && opts.set) throw new Error('不能同时指定 release 类型与 --set')
  if (release && !RELEASE_TYPES.includes(release)) {
    throw new Error(`未知的版本类型 "${release}"：可选 ${RELEASE_TYPES.join(' | ')}`)
  }

  const notes = opts.notesFile
    ? readFileSync(path.resolve(opts.notesFile), 'utf8')
    : (opts.notes ?? '')

  const result = bumpProjectVersion({
    root,
    release,
    set: opts.set ?? null,
    prereleaseId: opts.prereleaseId ?? '',
    notes,
    date: opts.date ?? formatDate(),
    dryRun: opts.dryRun === true,
  })

  let tag = null
  if (opts.tag) {
    tag = createReleaseTag({ root, version: result.to, dryRun: opts.dryRun === true })
  }

  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: true, from: result.from, to: result.to, dryRun: result.dryRun, files: [result.packageFile, result.changelogFile], tag }, null, 2)}\n`)
    return 0
  }

  const verb = result.dryRun ? '将把版本从' : '版本已从'
  process.stdout.write(`${verb} ${result.from} 更新为 ${result.to}\n`)
  process.stdout.write(`  ${result.packageFile}\n  ${result.changelogFile}\n`)
  if (tag) {
    process.stdout.write(tag.dryRun ? `  [dry-run] ${tag.command}\n` : `  已提交并打标签 ${tag.tag}\n`)
  } else if (!result.dryRun) {
    process.stdout.write(`下一步：编辑 CHANGELOG.md 确认摘要，然后 git add/commit 并 git tag -a v${result.to} -m "v${result.to}"（或重新用 --set/--tag 发布）\n`)
  }
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(`geini: ${error.message}\n`)
  process.exitCode = 1
}