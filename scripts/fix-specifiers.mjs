// 把源码里的相对导入说明符与仓库路径字面量对齐到磁盘上的真实文件：
//   - 相对导入：目标 .ts 存在就用 .ts（.mts 同理），否则保留 .js / .mjs；
//   - 路径字面量：'src/agent.js' 这类仓库内路径若对应 .ts 已存在，同步改写；
//   - 支持 --check 只检查不写入（exit 1 表示有漂移）。
// 迁移期工具：幂等，可重复执行；只看源码，不读 node_modules / 运行态目录。
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_DIRS = ['bin', 'core', 'src', 'web', 'mcp', 'scripts', 'test']
const SCAN_EXTS = new Set(['.ts', '.mts', '.js', '.mjs'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'fixtures', 'shadow'])
const ROOTS_WITH_LITERALS = ['bin/', 'core/', 'src/', 'web/', 'mcp/', 'scripts/', 'test/']
const LITERAL_ROOTS = ['start', 'bin/geini']

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function walk(dir, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(full, out)
    else if (SCAN_EXTS.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

async function walkRoots() {
  const files = []
  for (const dir of SCAN_DIRS) await walk(path.join(ROOT, dir), files)
  for (const name of ['start.js', 'start.ts']) {
    const full = path.join(ROOT, name)
    if (await exists(full)) files.push(full)
  }
  return files
}

// 统一：解析某个相对说明符在磁盘上对应的首选目标（存在 .ts/.mts 就升级）。
async function preferredRelative(fromFile, spec) {
  const dir = path.dirname(fromFile)
  if (spec.endsWith('.js')) {
    const base = path.resolve(dir, spec.slice(0, -3))
    if (await exists(`${base}.ts`)) return `${spec.slice(0, -3)}.ts`
    return spec
  }
  if (spec.endsWith('.mjs')) {
    const base = path.resolve(dir, spec.slice(0, -4))
    if (await exists(`${base}.mts`)) return `${spec.slice(0, -4)}.mts`
    return spec
  }
  return spec
}

// 统一：/core/x.js → /core/x.ts（浏览器侧绝对路径），目标 core/x.ts 存在才升级。
async function preferredBrowserCore(spec) {
  if (!spec.startsWith('/core/')) return spec
  if (spec.endsWith('.js')) {
    const rel = spec.slice('/core/'.length, -3)
    if (await exists(path.join(ROOT, `${rel}.ts`))) return `/core/${rel}.ts`
    return spec
  }
  if (spec.endsWith('.mjs')) {
    const rel = spec.slice('/core/'.length, -4)
    if (await exists(path.join(ROOT, `${rel}.mts`))) return `/core/${rel}.mts`
    return spec
  }
  return spec
}

// 统一：仓库内路径字面量（'src/agent.js' / '../core/ledger.js' / './bin/geini.js' 等）。
// 前缀（../ 或 ./）原样保留：调用方按自己的相对基准解释路径，只改仓库根以下的 stem+扩展名。
async function preferredLiteral(literal) {
  const match = /^((?:\.\.\/)?(?:\.\/)?)((?:bin|core|src|web|mcp|scripts|test|skills)\/[A-Za-z0-9_./-]+|start)\.(js|mjs)$/.exec(literal)
  if (!match) return literal
  const prefix = match[1] ?? ''
  const stem = match[2]
  const ext = match[3] === 'mjs' ? '.mts' : '.ts'
  if (await exists(path.join(ROOT, `${stem}${ext}`))) {
    return `${prefix}${stem}${ext}`
  }
  return literal
}

const IMPORT_RE = /((?:from\s*|import\s*\(\s*|import\s+|export\s+\*\s+from\s+|export\s+\{[^}]*\}\s+from\s*)['"])(\.{1,2}\/[^'"]+)(['"])/g
const BROWSER_CORE_RE = /((?:from\s*|import\s*\(\s*|import\s+)['"])(\/core\/[^'"]+)(['"])/g
const LITERAL_RE = new RegExp(`(['"\`])((?:\\.\\.\\/)?(?:\\.\\/)?(?:${['bin', 'core', 'src', 'web', 'mcp', 'scripts', 'test', 'skills'].join('|')}\\/[A-Za-z0-9_./-]+|start)\\.(?:js|mjs))\\1`, 'g')

async function transform(file, text) {
  let next = text
  // 1) 相对导入
  const specs = []
  next = next.replace(IMPORT_RE, (whole, pre, spec, quote) => {
    specs.push(spec)
    return whole
  })
  if (specs.length) {
    let i = 0
    const replacements = []
    for (const spec of specs) replacements.push(await preferredRelative(file, spec))
    next = next.replace(IMPORT_RE, (whole, pre, spec, quote) => `${pre}${replacements[i++]}${quote}`)
  }
  // 2) 浏览器 /core/* 导入
  const coreSpecs = []
  next.replace(BROWSER_CORE_RE, (whole, pre, spec) => { coreSpecs.push(spec); return whole })
  if (coreSpecs.length) {
    let i = 0
    const replacements = []
    for (const spec of coreSpecs) replacements.push(await preferredBrowserCore(spec))
    next = next.replace(BROWSER_CORE_RE, (whole, pre, spec, quote) => `${pre}${replacements[i++]}${quote}`)
  }
  // 3) 路径字面量（跳过 import/export 行之外的普通字符串）
  const literals = []
  next.replace(LITERAL_RE, (whole, quote, lit) => { literals.push(lit); return whole })
  if (literals.length) {
    const map = new Map()
    for (const lit of new Set(literals)) map.set(lit, await preferredLiteral(lit))
    next = next.replace(LITERAL_RE, (whole, quote, lit) => `${quote}${map.get(lit)}${quote}`)
  }
  return next
}

async function main() {
  const check = process.argv.includes('--check')
  const files = await walkRoots()
  let changed = 0
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    const next = await transform(file, text)
    if (next !== text) {
      changed += 1
      if (check) process.stdout.write(`drift: ${path.relative(ROOT, file).split(path.sep).join('/')}\n`)
      else await writeFile(file, next)
    }
  }
  if (check) {
    process.stdout.write(changed === 0 ? 'specifiers: ok\n' : `specifiers: ${changed} file(s) need rewrite\n`)
    process.exitCode = changed === 0 ? 0 : 1
  } else {
    process.stdout.write(`specifiers: rewrote ${changed} file(s)\n`)
  }
}

main().catch(error => {
  process.stderr.write(`fix-specifiers: ${error.message}\n`)
  process.exit(1)
})