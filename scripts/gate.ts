#!/usr/bin/env node
// 质量门禁：把分散的验证资产串成一条命令，本地与 CI 共用同一套口径。
// 用法：node scripts/gate.ts [--only verify,typecheck,...] [--skip name] [--list] [--bail]
// 步骤来源：package.json 的 verify 链（含红队/Web 边界/技能候选等专项）、typecheck、
// specifiers:check、arch、memory:eval、long-task-quality、prompt-shadow（解析 JSON 断言全部通过）。

import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const onlyArg = args.find(arg => arg.startsWith('--only='))?.slice('--only='.length) ?? argValue('--only')
const skip = new Set((argValue('--skip') ?? '').split(',').map(item => item.trim()).filter(Boolean))
const bail = args.includes('--bail')

function argValue(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] ?? '' : undefined
}

function nodeArgs(command) {
  const parts = String(command).trim().split(/\s+/)
  if (parts[0] !== 'node') throw new Error(`gate 只直接调度 node 脚本，收到：${command}`)
  return [path.resolve(root, parts[1]), ...parts.slice(2)]
}

async function buildSteps() {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const scripts = pkg.scripts ?? {}
  const steps = []

  // verify 链拆成独立步骤：哪条挂了在 CI 日志里一眼能看出来。
  for (const command of String(scripts.verify ?? '').split('&&').map(item => item.trim()).filter(Boolean)) {
    const [script, ...rest] = nodeArgs(command)
    const base = path.basename(script).replace(/\.(ts|mts|js|mjs)$/, '')
    steps.push({ name: base === 'verify' ? 'verify' : base, argv: [script, ...rest] })
  }

  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  const hasTsc = await access(tsc).then(() => true, () => false)
  steps.push({
    name: 'typecheck',
    argv: hasTsc
      ? [tsc, '-p', 'tsconfig.json', '--noEmit']
      : null,
    missing: hasTsc ? '' : '缺少 typescript（devDependencies）：先运行 npm install 再跑 gate；运行时仍然零依赖',
  })
  for (const [name, scriptKey] of [['specifiers', 'specifiers:check'], ['arch', 'arch']]) {
    if (!scripts[scriptKey]) continue
    steps.push({ name, argv: nodeArgs(scripts[scriptKey]) })
  }
  steps.push({ name: 'memory-eval', argv: nodeArgs(scripts['memory:eval'] ?? 'node scripts/memory-eval.ts') })
  steps.push({ name: 'long-task-quality', argv: [path.join(root, 'scripts', 'long-task-quality.ts')] })
  steps.push({ name: 'prompt-shadow', argv: [path.join(root, 'scripts', 'prompt-shadow.ts'), '--json'], evaluate: gradeShadow })
  return steps
}

// prompt-shadow 只输出评分，不设退出码：这里把"有 case 没过"翻译成门禁失败。
function gradeShadow(stdout) {
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch (error) {
    return `无法解析 prompt-shadow 的 JSON 输出：${error.message}`
  }
  const rows = Array.isArray(parsed?.rows) ? parsed.rows : []
  if (rows.length === 0) return 'prompt-shadow 没有跑出任何 case（test/shadow/cases.json 是空的？）'
  const failing = []
  for (const row of rows) {
    for (const side of ['baseline', 'variant']) {
      const grade = row?.[side]?.grade
      if (!grade?.pass) failing.push(`${row?.name ?? '(unnamed)'} [${side}]：${(grade?.failures ?? ['缺少评分']).join('；')}`)
    }
  }
  return failing.length ? `影子评测未通过 ${failing.length} 项：\n  ${failing.join('\n  ')}` : ''
}

function runStep(step: any): Promise<{ ok: boolean; ms: number; detail: string }> {
  return new Promise(resolve => {
    const started = Date.now()
    const capture = typeof step.evaluate === 'function'
    const child = spawn(process.execPath, step.argv, {
      cwd: root,
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      env: gateEnv(),
    })
    let stdout = ''
    if (capture) child.stdout.on('data', chunk => (stdout += chunk))
    child.on('error', error => resolve({ ok: false, ms: Date.now() - started, detail: `无法启动：${error.message}` }))
    child.on('close', code => {
      const ms = Date.now() - started
      if (code !== 0) return resolve({ ok: false, ms, detail: capture ? `退出码 ${code}\n${stdout.slice(-2000)}` : `退出码 ${code}` })
      if (capture) {
        const failure = step.evaluate(stdout)
        if (failure) return resolve({ ok: false, ms, detail: failure })
      }
      resolve({ ok: true, ms, detail: '' })
    })
  })
}

// 门禁必须跑完整套件：清掉宿主 shell 里残留的用例过滤器，避免 verify 子进程只跑子集甚至 0 条却报 ok。
export function gateEnv(baseEnv: any = process.env) {
  const env = { ...baseEnv, CI: baseEnv.CI ?? '1' }
  delete env.GEINI_VERIFY_FILTER
  return env
}

async function main() {
  const steps = await buildSteps()
  const wanted = onlyArg ? new Set(String(onlyArg).split(',').map(item => item.trim()).filter(Boolean)) : null
  if (args.includes('--list')) {
    for (const step of steps) process.stdout.write(`${step.name}\n`)
    process.exit(0)
  }
  const selected = steps.filter(step => (wanted ? wanted.has(step.name) : true) && !skip.has(step.name))
  if (selected.length === 0) {
    process.stderr.write(`gate: 没有匹配的步骤（可用：${steps.map(step => step.name).join(', ')}）\n`)
    process.exit(1)
  }

  const failures = []
  const totalStarted = Date.now()
  process.stdout.write(`gate: ${selected.length} steps（${selected.map(step => step.name).join(' → ')}）\n`)
  for (const [index, step] of selected.entries()) {
    const prefix = `[${index + 1}/${selected.length}] ${step.name}`
    if (!step.argv) {
      failures.push({ name: step.name, detail: step.missing })
      process.stdout.write(`${prefix} ... FAIL\n  ${step.missing}\n`)
      if (bail) break
      continue
    }
    process.stdout.write(`${prefix} ... `)
    const result = await runStep(step)
    if (result.ok) {
      process.stdout.write(`ok (${(result.ms / 1000).toFixed(1)}s)\n`)
    } else {
      process.stdout.write(`FAIL (${(result.ms / 1000).toFixed(1)}s)\n`)
      if (result.detail) process.stdout.write(`  ${result.detail.split('\n').join('\n  ')}\n`)
      failures.push({ name: step.name, detail: result.detail })
      if (bail) break
    }
  }

  const totalSec = ((Date.now() - totalStarted) / 1000).toFixed(1)
  if (failures.length > 0) {
    process.stdout.write(`\ngate: ${selected.length - failures.length} passed, ${failures.length} failed (${totalSec}s)\n`)
    process.stdout.write(`失败步骤：${failures.map(item => item.name).join(', ')}\n`)
    process.exit(1)
  }
  process.stdout.write(`\ngate: ${selected.length} passed, 0 failed (${totalSec}s)\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}