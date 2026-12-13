import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { executeTool } from '../src/tools.js'

// 基准必须跑当前这份源码：仓库被移动或改名后，钉死绝对路径测到的是"不存在的目录"。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = path.join(ROOT, 'bin', 'geini.js')

spawnSync(process.execPath, [ENTRY, '--help'])
const times = []
for (let i = 0; i < 5; i++) {
  const t = process.hrtime.bigint()
  spawnSync(process.execPath, [ENTRY, '--help'])
  times.push(Number(process.hrtime.bigint() - t) / 1e6)
}
console.log('startup_ms:', times.map(x => x.toFixed(0)).join(','))

const t0 = Date.now()
const out = await executeTool(
  'Grep',
  { pattern: 'TODO', path: '.', head_limit: 5 },
  { cwd: ROOT, todos: [] },
)
console.log('grep_ms:', Date.now() - t0, 'result_chars:', String(out).length)
