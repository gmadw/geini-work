// 结构守卫：分层方向、core 纯净性、依赖环与文件规模（新增文件硬限制 + 既有超限文件仅告警）。
// 这些约束原先只写在 AGENTS.md 里，靠一次性目测挡不住漂移；这里把它们变成可重复执行的检查。
// 只读：不会改任何源码，也不会改 AGENTS.md（该文件由人维护）。
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_DIRS = ['bin', 'src', 'core', 'web', 'mcp']
const SCAN_EXTS = new Set(['.js', '.mjs', '.ts', '.mts'])
export const FILE_LINE_LIMIT = 450

// 既有超限文件的登记基线（物理行数）。基线只用于报告当前规模与基线的差异（仅告警，不阻断）；
// 未登记的新文件超过 FILE_LINE_LIMIT 才失败。成块新增逻辑仍优先拆成独立模块；
// 需要登记或移除基线时由维护者更新这里，AGENTS.md 不再复制这份数字清单。
export const OVERSIZE_BASELINE = Object.freeze({
  'web/app.ts': 4973,
  'src/agent.ts': 4637,
  'src/web-server.ts': 1727,
  'src/cli.ts': 1270,
  'web/panel.ts': 1258,
  'src/repl.ts': 1257,
  'src/tui.ts': 1239,
  'web/view.ts': 740,
  'src/tools.ts': 738,
  'src/web.ts': 647,
  'src/cron.ts': 585,
  'web/cron-modal.ts': 524,
  'src/acp.ts': 521,
  'web/provider.ts': 516,
  'mcp/_lib/sessions.mts': 485,
  'core/ledger.ts': 475,
  'src/config.ts': 464,
  'core/advisor.ts': 456,
})

function lineCount(text) {
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

async function walk(dir, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    // 目录不存在（例如裁剪过的发行包）就不扫它。
    if (error.code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(full, out)
    else if (SCAN_EXTS.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

function mergeUntilFrom(lines, start) {
  let statement = lines[start]
  let index = start
  while (!/\bfrom\s*['"]/.test(statement) && index + 1 < lines.length && index - start < 80 && !/;\s*$/.test(statement)) {
    index += 1
    statement += ' ' + lines[index].trim()
  }
  return { statement, index }
}

// 提取本地/外部 import specifier。只做静态扫描，不执行被扫描文件；
// 动态 import() 按字面量识别，模板字符串之类的动态目标不计入依赖图。
export function extractSpecifiers(source) {
  const specs = []
  const lines = source.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*import\b/.test(line)) {
      const oneLine = line.match(/\bfrom\s*['"]([^'"]+)['"]/) || line.match(/^\s*import\s*['"]([^'"]+)['"]/)
      if (oneLine) {
        specs.push(oneLine[1])
        continue
      }
      const { statement, index } = mergeUntilFrom(lines, i)
      const multi = statement.match(/\bfrom\s*['"]([^'"]+)['"]/)
      if (multi) {
        specs.push(multi[1])
        i = index
        continue
      }
    } else if (/^\s*export\s*(\*|\{)/.test(line) || /^\s*export\b.*\bfrom\s*['"]/.test(line)) {
      const oneLine = line.match(/\bfrom\s*['"]([^'"]+)['"]/)
      if (oneLine) {
        specs.push(oneLine[1])
        continue
      }
      const { statement, index } = mergeUntilFrom(lines, i)
      const multi = statement.match(/\bfrom\s*['"]([^'"]+)['"]/)
      if (multi) {
        specs.push(multi[1])
        i = index
        continue
      }
    }
    for (const match of line.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(match[1])
  }
  return specs
}

function resolveLocal(fromDir, spec, fileSet) {
  const base = path.resolve(fromDir, spec)
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, `${base}.ts`, `${base}.mts`, path.join(base, 'index.js'), path.join(base, 'index.mjs'), path.join(base, 'index.ts'), path.join(base, 'index.mts')]) {
    if (fileSet.has(path.resolve(candidate))) return path.resolve(candidate)
  }
  return null
}

function findCycles(graph) {
  const color = new Map()
  const stack = []
  const cycles = []
  const visit = node => {
    color.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue
      const state = color.get(next) ?? 0
      if (state === 0) visit(next)
      else if (state === 1) cycles.push([...stack.slice(stack.indexOf(next)), next])
    }
    stack.pop()
    color.set(node, 2)
  }
  for (const node of graph.keys()) if (!color.get(node)) visit(node)
  return cycles
}

// 迁移期兼容：基线键沿用旧 .js/.mjs 名字，按"去扩展名"归一化匹配，
// 这样 .js 改名 .ts 的前后都能命中同一基线。
function stemOf(name) {
  return name.replace(/\.(js|mjs|ts|mts)$/, '')
}

const BASELINE_BY_STEM = new Map(Object.entries(OVERSIZE_BASELINE).map(([name, lines]) => [stemOf(name), lines]))

export async function analyzeArchitecture(root = ROOT) {
  const files = []
  for (const dir of SCAN_DIRS) await walk(path.join(root, dir), files)
  const toRel = file => path.relative(root, file).split(path.sep).join('/')
  const fileSet = new Set(files.map(file => path.resolve(file)))
  const graph = new Map()
  const violations = []
  const sizes = new Map()
  for (const file of files) {
    const rel = toRel(file)
    const layer = rel.split('/')[0]
    const text = await readFile(file, 'utf8')
    sizes.set(rel, lineCount(text))
    if (layer === 'core') {
      if (/\bprocess\b/.test(text)) violations.push({ rule: 'core-process', file: rel })
      if (/\brequire\s*\(/.test(text)) violations.push({ rule: 'core-require', file: rel })
    }
    const deps = []
    for (const spec of extractSpecifiers(text)) {
      // 浏览器侧的 `/core/x.js` 是相对站点根（web-server 把 /core/ 映射到仓库 core/），按本地依赖解析。
      const browserCore = layer === 'web' && spec.startsWith('/core/')
      if (spec.startsWith('.') || browserCore) {
        const targetAbs = browserCore
          ? resolveLocal(root, `.${spec}`, fileSet)
          : resolveLocal(path.dirname(file), spec, fileSet)
        if (!targetAbs) {
          violations.push({ rule: 'unresolved-import', file: rel, target: spec })
          continue
        }
        const target = toRel(targetAbs)
        deps.push(target)
        const targetLayer = target.split('/')[0]
        if (layer === 'core' && targetLayer !== 'core') violations.push({ rule: 'layer-direction', file: rel, target })
        if (layer === 'src' && targetLayer === 'web') violations.push({ rule: 'layer-direction', file: rel, target })
        if (layer === 'web' && targetLayer === 'src') violations.push({ rule: 'layer-direction', file: rel, target })
      } else if (spec.startsWith('node:')) {
        if (layer === 'core') violations.push({ rule: 'core-node-import', file: rel, target: spec })
        if (layer === 'web') violations.push({ rule: 'web-node-import', file: rel, target: spec })
      } else {
        violations.push({ rule: 'external-dependency', file: rel, target: spec })
      }
    }
    graph.set(rel, [...new Set(deps)])
  }
  const cycles = findCycles(graph)
  const edges = [...graph.values()].reduce((sum, deps) => sum + deps.length, 0)
  const oversize = []
  const sizeViolations = []
  const sizeWarnings = []
  for (const [file, lines] of sizes) {
    const baseline = BASELINE_BY_STEM.get(stemOf(file))
    if (lines <= FILE_LINE_LIMIT) {
      if (baseline !== undefined) oversize.push({ file, lines, baseline, recovered: true })
      continue
    }
    oversize.push({ file, lines, baseline: baseline ?? null })
    if (baseline === undefined) sizeViolations.push({ rule: 'new-oversize', file, lines, limit: FILE_LINE_LIMIT })
    else if (lines > baseline) sizeWarnings.push({ rule: 'oversize-growth', file, lines, baseline, delta: lines - baseline })
  }
  oversize.sort((left, right) => right.lines - left.lines || left.file.localeCompare(right.file))
  sizeWarnings.sort((left, right) => left.file.localeCompare(right.file))
  return {
    files: files.length,
    edges,
    violations,
    cycles,
    sizeViolations,
    sizeWarnings,
    oversize,
    ok: violations.length === 0 && cycles.length === 0 && sizeViolations.length === 0,
  }
}

function renderReport(result, { detailed = false } = {}) {
  const lines = ['结构守卫（arch-check）', '']
  const mark = count => (count === 0 ? 'ok' : 'FAIL')
  const oversizeCount = result.oversize.filter(item => !item.recovered).length
  lines.push(`- 扫描文件：${result.files}，本地依赖边：${result.edges}`)
  lines.push(`- [${mark(result.violations.length)}] 分层方向 / core 纯净性 / 零外部依赖：${result.violations.length} 项违规`)
  lines.push(`- [${mark(result.cycles.length)}] 依赖环：${result.cycles.length} 个`)
  lines.push(`- [${mark(result.sizeViolations.length)}] 文件规模守卫（新增文件 >${FILE_LINE_LIMIT} 行拒绝；既有超限文件仅告警，共 ${oversizeCount} 个超限）：${result.sizeViolations.length} 项违规`)
  for (const violation of result.violations) {
    lines.push(`  - ${violation.rule}: ${violation.file}${violation.target ? ` -> ${violation.target}` : ''}`)
  }
  for (const cycle of result.cycles) lines.push(`  - cycle: ${cycle.join(' -> ')}`)
  for (const item of result.sizeViolations) {
    lines.push(`  - 新超限文件: ${item.file}（${item.lines} 行 > ${item.limit}）`)
  }
  if (result.sizeWarnings.length > 0) {
    lines.push(`- 告警（不阻断）：既有超限文件相对基线增长 ${result.sizeWarnings.length} 个；加 --report 查看明细，新增逻辑优先抽成独立模块`)
  }
  if (detailed) {
    lines.push('', '## 超限文件清单（仅告警）', '', '| 文件 | 行数 | 基线 | 状态 |', '| --- | ---: | ---: | --- |')
    for (const item of result.oversize) {
      const status = item.recovered
        ? '已达标，可删基线'
        : item.baseline === null
          ? '新超限（违规）'
          : item.lines > item.baseline
            ? `+${item.lines - item.baseline}（仅告警）`
            : item.lines < item.baseline
              ? `-${item.baseline - item.lines}`
              : '持平'
      lines.push(`| \`${item.file}\` | ${item.lines} | ${item.baseline ?? '-'} | ${status} |`)
    }
  }
  return lines.join('\n') + '\n'
}

async function main() {
  const args = process.argv.slice(2)
  const result = await analyzeArchitecture()
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  } else {
    process.stdout.write(renderReport(result, { detailed: args.includes('--report') }))
  }
  process.exitCode = result.ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    process.stderr.write(`arch-check: ${error.message}\n`)
    process.exit(1)
  })
}