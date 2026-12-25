import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_DIRS = ['bin', 'src', 'core', 'scripts', 'web', 'mcp']
const SCAN_FILES = ['start.ts', 'start.ts']
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts'])

const PORTABILITY = {
  'node:child_process': { kind: 'node-only', adapter: 'Web Worker / server RPC' },
  'node:crypto': { kind: 'partial', adapter: 'Web Crypto (crypto.randomUUID, subtle.digest)' },
  'node:dns/promises': { kind: 'node-only', adapter: 'server RPC (DNS lookup)' },
  'node:fs': { kind: 'node-only', adapter: 'OPFS / server RPC' },
  'node:fs/promises': { kind: 'node-only', adapter: 'OPFS / server RPC' },
  'node:http': { kind: 'node-only', adapter: 'server-only' },
  'node:net': { kind: 'node-only', adapter: 'server-only' },
  'node:os': { kind: 'node-only', adapter: 'navigator / server RPC' },
  'node:path': { kind: 'node-only', adapter: 'POSIX path helpers in core' },
  'node:readline': { kind: 'node-only', adapter: 'DOM input events' },
  'node:readline/promises': { kind: 'node-only', adapter: 'DOM input events' },
  'node:string_decoder': { kind: 'partial', adapter: 'TextDecoder({ stream: true })' },
  'node:url': { kind: 'partial', adapter: 'URL + import.meta.url' },
}

const NODE_GLOBALS = {
  process: 'process env/argv/stdout — replace with injected host object',
  Buffer: 'Uint8Array / TextEncoder',
  __dirname: 'fileURLToPath(import.meta.url)',
  __filename: 'fileURLToPath(import.meta.url)',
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
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(full, out)
    else if (EXTENSIONS.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function names(clause) {
  return clause
    .replace(/[{}*\s]/g, ' ')
    .split(/[,;]/)
    .map(part => part.trim().split(/\s+as\s+/)[0])
    .filter(Boolean)
}

function stripComments(text) {
  const blank = match => match.replace(/[^\n]/g, ' ')
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:])\/\/[^\n]*/g, (match, lead) => lead + ' '.repeat(match.length - lead.length))
}

export function scanSource(file, source) {
  const text = stripComments(source)
  const imports = []
  const patterns = [
    {
      re: /import\s+([^'";]*?)\s+from\s+['"]node:([^'"]+)['"]/g,
      groups: match => ({ clause: match[1], module: match[2] }),
    },
    {
      re: /import\s+['"]node:([^'"]+)['"]/g,
      groups: match => ({ clause: '', module: match[1] }),
    },
    {
      re: /import\(\s*['"]node:([^'"]+)['"]\s*\)/g,
      groups: match => ({ clause: '', module: match[1] }),
    },
    {
      re: /require\(\s*['"]node:([^'"]+)['"]\s*\)/g,
      groups: match => ({ clause: '', module: match[1] }),
    },
  ]
  for (const { re, groups } of patterns) {
    re.lastIndex = 0
    let match
    while ((match = re.exec(text))) {
      const { clause, module } = groups(match)
      const imported = names(clause)
      imports.push({
        module: `node:${module}`,
        names: imported.length ? imported : ['*'],
        line: lineAt(text, match.index),
        file: path.relative(ROOT, file).split(path.sep).join('/'),
      })
    }
  }

  const globals = []
  for (const [name, note] of Object.entries(NODE_GLOBALS)) {
    const re = new RegExp(`\\b${name}\\b`, 'g')
    const count = (text.match(re) ?? []).length
    if (count) {
      globals.push({
        name,
        count,
        note,
        file: path.relative(ROOT, file).split(path.sep).join('/'),
      })
    }
  }
  return { imports, globals }
}

async function scanPackage() {
  const raw = await readFile(path.join(ROOT, 'package.json'), 'utf8')
  const pkg = JSON.parse(raw)
  return {
    name: pkg.name,
    version: pkg.version,
    type: pkg.type,
    engines: pkg.engines ?? {},
    bin: pkg.bin ?? {},
    scripts: pkg.scripts ?? {},
    dependencies: pkg.dependencies ?? {},
    devDependencies: pkg.devDependencies ?? {},
    optionalDependencies: pkg.optionalDependencies ?? {},
    peerDependencies: pkg.peerDependencies ?? {},
  }
}

export async function collect() {
  const pkg = await scanPackage()
  const files = [
    ...(await Promise.all(SCAN_DIRS.map(dir => walk(path.join(ROOT, dir))))).flat(),
    ...SCAN_FILES.map(file => path.join(ROOT, file)),
  ].sort()

  const modules = new Map()
  const perFile = new Map()
  const globals = []
  for (const file of files) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const scanned = scanSource(file, text)
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (!perFile.has(rel)) perFile.set(rel, { imports: [], hasNode: false })
    for (const entry of scanned.imports) {
      modules.set(entry.module, (modules.get(entry.module) ?? 0) + 1)
      perFile.get(rel).imports.push(entry)
      perFile.get(rel).hasNode = true
    }
    globals.push(...scanned.globals)
  }

  const moduleRows = [...modules.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([module, count]) => {
      const api = [...new Set(
        [...perFile.values()].flatMap(f => f.imports).filter(i => i.module === module).flatMap(i => i.names),
      )].sort()
      return { module, count, api, ...(PORTABILITY[module] ?? { kind: 'node-only', adapter: '—' }) }
    })

  const portable = [...perFile.keys()].filter(file => !perFile.get(file).hasNode).sort()
  const coupled = [...perFile.keys()].filter(file => perFile.get(file).hasNode).sort()

  const allFiles = [...perFile.keys()]
  const coreFiles = allFiles.filter(file => file.startsWith('core/'))
  const coreCoupled = coupled.filter(file => file.startsWith('core/'))
  return {
    generatedAt: new Date().toISOString(),
    root: ROOT,
    package: pkg,
    filesScanned: files.length,
    modules: moduleRows,
    globals,
    portable,
    coupled,
    coreFiles,
    coreCoupled,
    totalImports: [...modules.values()].reduce((sum, n) => sum + n, 0),
  }
}

function markdown(report) {
  const { package: pkg, modules, globals, portable, coupled } = report
  const deps = Object.keys(pkg.dependencies)
  const optional = Object.keys(pkg.optionalDependencies)
  const dev = Object.keys(pkg.devDependencies)
  const lines = []

  lines.push('# geini 依赖体检报告', '')
  lines.push(`生成时间：${report.generatedAt}`)
  lines.push(`扫描范围：${report.filesScanned} 个 JS 文件（${[...SCAN_DIRS, ...SCAN_FILES].join(' / ')}）`, '')

  lines.push('## 结论', '')
  lines.push(`- 运行时依赖：${deps.length === 0 ? '0（零依赖）' : deps.join(', ')}`)
  lines.push(`- optionalDependencies：${optional.length ? optional.join(', ') : '0'}`)
  lines.push(`- devDependencies：${dev.length ? dev.join(', ') : '0'}`)
  lines.push(`- Node 内置模块：${modules.length} 个，共 ${report.totalImports} 处 import`)
  lines.push(`- core/ 文件：${report.coreFiles?.length ?? 0} 个，其中直接依赖 node: 的 ${report.coreCoupled?.length ?? 0} 个`)
  lines.push(`- 无直接 node: 导入的文件：${portable.length} 个；Node 耦合文件：${coupled.length} 个`)
  lines.push('')
  lines.push('> 零依赖策略不变：加速用的 Rust/napi 产物属于可选构建物，不写进 `dependencies`；')
  lines.push('> 缺失时 CLI / Web 自动回退到纯 JS 实现。')
  lines.push('')

  lines.push('## package.json 体检', '')
  lines.push('| 字段 | 值 |', '| --- | --- |')
  lines.push(`| name / version | \`${pkg.name}@${pkg.version}\` |`)
  lines.push(`| type | \`${pkg.type}\` |`)
  lines.push(`| engines.node | \`${pkg.engines.node ?? '未声明'}\` |`)
  lines.push(`| bin | ${Object.keys(pkg.bin).map(k => `\`${k}\``).join(', ') || '—'} |`)
  lines.push(`| dependencies | ${deps.length ? deps.map(d => `\`${d}\``).join(', ') : '**无**'} |`)
  lines.push(`| devDependencies | ${dev.length ? dev.map(d => `\`${d}\``).join(', ') : '**无**'} |`)
  lines.push(`| optionalDependencies | ${optional.length ? optional.map(d => `\`${d}\``).join(', ') : '**无**'} |`)
  lines.push('')

  lines.push('## Node 专属 API 清单', '')
  lines.push('按模块汇总；`kind` 为 `node-only` 的模块在浏览器/安卓中必须换成宿主适配器。', '')
  lines.push('| 模块 | 位置数 | 移植性 | 浏览器/安卓替代 | 用到的 API |')
  lines.push('| --- | ---: | --- | --- | --- |')
  for (const row of modules) {
    const kind = row.kind === 'node-only' ? '**node-only**' : row.kind === 'partial' ? 'partial' : row.kind
    lines.push(`| \`${row.module}\` | ${row.count} | ${kind} | ${row.adapter} | ${row.api.map(a => `\`${a}\``).join(', ')} |`)
  }
  lines.push('')

  lines.push('### 逐文件明细', '')
  const byFile = new Map()
  for (const row of modules) {
    for (const item of report.details ?? []) {
      if (item.module !== row.module) continue
      if (!byFile.has(item.file)) byFile.set(item.file, [])
      byFile.get(item.file).push(`${item.module}:${item.line}`)
    }
  }
  if (byFile.size) {
    for (const file of [...byFile.keys()].sort()) {
      lines.push(`- \`${file}\` — ${[...new Set(byFile.get(file))].join(', ')}`)
    }
  } else {
    for (const file of coupled) lines.push(`- \`${file}\``)
  }
  lines.push('')

  if (globals.length) {
    lines.push('### Node 全局对象', '')
    lines.push('| 全局 | 出现次数 | 说明 | 文件 |', '| --- | ---: | --- | --- |')
    const merged = new Map()
    for (const item of globals) {
      const key = item.name
      if (!merged.has(key)) merged.set(key, { ...item, files: new Set(), count: 0 })
      const row = merged.get(key)
      row.count += item.count
      row.files.add(item.file)
    }
    for (const row of merged.values()) {
      lines.push(`| \`${row.name}\` | ${row.count} | ${row.note} | ${[...row.files].map(f => `\`${f}\``).join(', ')} |`)
    }
    lines.push('')
  }

  lines.push('## 可移植性分层', '')
  lines.push('### 无直接 node: 导入', '')
  lines.push('`core/` 下的文件承诺浏览器/安卓可用；其余文件即便本身不 import `node:`，')
  lines.push('也可能通过 `tools` / `runtime` 间接依赖 Node，不要直接搬进 WebView。')
  lines.push('')
  lines.push(portable.length ? portable.map(f => `- \`${f}\``).join('\n') : '- （无）')
  lines.push('')
  lines.push('### 需要 Node 适配器（CLI 侧保留）', '')
  lines.push(coupled.length ? coupled.map(f => `- \`${f}\``).join('\n') : '- （无）')
  lines.push('')

  lines.push('## 双端化建议', '')
  lines.push('1. 纯逻辑继续沉到 `core/`：不 import `node:*`，不读 `process`，输入输出只走参数。')
  lines.push('2. Node 能力（文件、进程、网络、会话落盘）收敛到 `src/adapters/`，浏览器侧用同样的接口接后端 API。')
  lines.push('3. Web 端只依赖 `core/` + 一个 HTTP/SSE 传输层；安卓 App 复用同一份 `web/`（WebView/Capacitor/TWA）。')
  lines.push('')
  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const report: any = await collect()
  report.details = []
  for (const file of report.coupled) {
    const text = await readFile(path.join(ROOT, file), 'utf8')
    report.details.push(...scanSource(path.join(ROOT, file), text).imports)
  }
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return
  }
  const text = markdown(report)
  const outIndex = args.indexOf('--out')
  if (outIndex !== -1 && args[outIndex + 1]) {
    const out = path.resolve(ROOT, args[outIndex + 1])
    await writeFile(out, text, 'utf8')
    process.stdout.write(`wrote ${path.relative(ROOT, out)} (${text.length} chars)\n`)
  } else {
    process.stdout.write(text)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    process.stderr.write(`dep-health: ${error.message}\n`)
    process.exit(1)
  })
}
