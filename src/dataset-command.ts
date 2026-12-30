// `geini dataset export` 子命令：把历史会话轨迹脱敏导出为 JSONL / prompt-shadow cases / memory-eval fixture。
import path from 'node:path'
import { renderDatasetSummary } from '../core/dataset.ts'
import { exportTrajectories } from './dataset.ts'

const FORMATS = ['trajectory', 'shadow', 'memory-eval']
const SPLITS = ['train', 'holdout']

export async function runDatasetCommand(opts) {
  const action = opts._[1] ?? 'export'
  if (action !== 'export') throw new Error(`未知 dataset 子命令 "${action}"：目前只支持 export`)
  const cwd = opts.cwd ? path.resolve(String(opts.cwd)) : process.cwd()
  const limit = Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0 ? Math.floor(Number(opts.limit)) : 20
  const maxChars = Number.isFinite(Number(opts.maxChars)) && Number(opts.maxChars) >= 200 ? Math.floor(Number(opts.maxChars)) : 2000
  const sessionIds = opts.session ? [String(opts.session).trim()].filter(Boolean) : null
  const format = opts.format ? String(opts.format) : 'trajectory'
  if (!FORMATS.includes(format)) throw new Error(`--format 只支持 ${FORMATS.join(' / ')}，收到 "${format}"`)
  const split = opts.split ? String(opts.split) : null
  if (split && !SPLITS.includes(split)) throw new Error(`--split 只支持 ${SPLITS.join(' / ')}，收到 "${split}"`)
  const exported = await exportTrajectories({
    cwd,
    out: opts.out ? String(opts.out) : undefined,
    sessionIds,
    all: opts.all === true,
    limit,
    maxChars,
    format,
    split,
    resolveArtifacts: opts.resolveArtifacts === true,
  })
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({
      out: exported.out,
      manifestPath: exported.manifestPath,
      format: exported.format,
      bytes: exported.bytes,
      ...exported.summary,
      manifest: exported.manifest,
      errors: exported.errors,
    }, null, 2)}\n`)
    // --json 只改输出格式，不改退出码：零记录与文本模式一样按失败退出，脚本才不会把空数据集当成功。
    return exported.summary.records ? 0 : 1
  }
  for (const line of exported.errors) process.stderr.write(`[dataset] 跳过 ${line}\n`)
  process.stdout.write(`${renderDatasetSummary(exported.summary)}\n`)
  if (!exported.summary.records) {
    process.stderr.write('[dataset] 没有导出任何轨迹（检查 --session / --all / --cwd 是否有可读会话）\n')
    return 1
  }
  process.stdout.write(`已写入：${exported.out}（${exported.format}，${exported.bytes} 字节）\n`)
  process.stdout.write(`manifest：${exported.manifestPath}\n`)
  return 0
}
