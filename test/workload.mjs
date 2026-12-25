import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTuiState, appendTuiTranscript, renderTuiFrame } from '../src/tui-render.ts'
import { executeTool } from '../src/tools.ts'

// 仓库可能被移动或改名：工作负载要跑当前这份源码，不能钉死某个绝对路径。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const blocks = []
for (let i = 0; i < 60; i++) {
  blocks.push(`user: 请检查 src/${i}.js 里的工具实现，并说明为什么这样设计。`)
  blocks.push(`assistant: 我看了 src/${i}.js，工具实现分成纯逻辑和 IO 两部分，这样便于测试。`)
  blocks.push(`· Read src/${i}.js`)
  blocks.push(`  1: import { spawn } from 'node:child_process'\n  2: export function run() {}\n  3: // 中文注释混排，宽度计算要按显示宽度来算才不会错位。`)
  blocks.push(`[result] ok`)
}
const transcript = blocks.join('\n')

const state = createTuiState()
state.transcript = transcript
state.width = 120
state.height = 40

const info = { model: 'deepseek-ai/DeepSeek-V4.1-Flash', provider: 'openai', mode: 'default', cwd: ROOT }

const t0 = performance.now()
for (let i = 0; i < 400; i++) {
  appendTuiTranscript(state, `\n[chunk ${i}] new output line for redraw\n`)
  renderTuiFrame(state, info)
}
const t1 = performance.now()

const t2 = performance.now()
for (let i = 0; i < 3; i++) {
  await executeTool('Grep', { pattern: 'export', path: 'src', head_limit: 50 }, { cwd: ROOT, todos: [] })
  await executeTool('Glob', { pattern: 'src/**/*.js' }, { cwd: ROOT, todos: [] })
}
const t3 = performance.now()

console.log(`tui_ms: ${(t1 - t0).toFixed(0)}  tools_ms: ${(t3 - t2).toFixed(0)}`)
