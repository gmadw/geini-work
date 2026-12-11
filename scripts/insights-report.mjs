// 生成 docs/insights.md：把跨会话度量、趋势与派生经验沉淀成可提交、可 diff 的报告。
// 形态对齐 scripts/dep-health.mjs：--out 写文件，--json 打印机器可读结果。

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildInsights } from '../src/insights.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function valueOf(args, name) {
  const index = args.indexOf(name)
  return index === -1 ? null : args[index + 1]
}

async function main() {
  const args = process.argv.slice(2)
  const cwd = valueOf(args, '--cwd') ?? ROOT
  const days = Number(valueOf(args, '--days') ?? 14)
  if (!Number.isInteger(days) || days <= 0) throw new Error('--days 需要正整数')

  // propose 只写候选文件：生成报告不该顺手改长期记忆。
  const result = await buildInsights({ cwd, days, propose: true })

  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(result.json, null, 2)}\n`)
    return
  }

  const out = valueOf(args, '--out')
  if (out) {
    const target = path.resolve(ROOT, out)
    await writeFile(target, result.markdown, 'utf8')
    process.stdout.write(`wrote ${path.relative(ROOT, target)} (${result.markdown.length} chars)\n`)
    return
  }
  process.stdout.write(result.markdown)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    process.stderr.write(`insights-report: ${error.message}\n`)
    process.exit(1)
  })
}
