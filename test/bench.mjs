import { spawnSync } from 'node:child_process'
import { executeTool } from '../src/tools.js'

spawnSync(process.execPath, ['../bin/geini.js', '--help'])
const times = []
for (let i = 0; i < 5; i++) {
  const t = process.hrtime.bigint()
  spawnSync(process.execPath, ['../bin/geini.js', '--help'])
  times.push(Number(process.hrtime.bigint() - t) / 1e6)
}
console.log('startup_ms:', times.map(x => x.toFixed(0)).join(','))

const t0 = Date.now()
const out = await executeTool(
  'Grep',
  { pattern: 'TODO', path: 'ghidra_12.2_PUBLIC', head_limit: 5 },
  { cwd: 'D:/TOOL', todos: [] },
)
console.log('grep_ms:', Date.now() - t0, 'result_chars:', String(out).length)