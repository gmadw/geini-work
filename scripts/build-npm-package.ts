// npm 发布暂存构建：把源码 .ts/.mts 剥离类型为纯 JS，并把相对导入说明符改写到 .js/.mjs。
// 为什么必须做这一步：Node 22+ 原生类型剥离拒绝处理 node_modules 目录内的 .ts 文件
// （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。源码仓库根 package.json 保持 .ts 直跑契约不变；
// 发布用 buildNpmPackage 产出的纯 JS 暂存目录打包，保证安装进 node_modules 后 CLI、SDK import、Web 与 MCP 子进程全部原生可跑。
import { spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypescriptSource } from '../src/ts-strip.ts'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const STAGING_BASENAME = 'npm-package'

const CODE_DIRS = ['bin', 'src', 'core', 'web', 'mcp']
const SKIP_DIRS = new Set(['node_modules', '.git', '.geini', '.workspace'])
// 左边界排除引号、点、连字符与标识符字符，避免把 '--import'、opts.from 或注释里的文字误判成 import/from 关键字。
const FROM_TS_RE = /((?<![\w$'"./-])from\s+)(['"])(\.[^'"]+?)\.(ts|mts)\2/g
const BARE_IMPORT_TS_RE = /((?<![\w$'"./-])import\s+)(['"])(\.[^'"]+?)\.(ts|mts)\2/g
const DYNAMIC_IMPORT_TS_RE = /((?<![\w$'"./-])import\s*\(\s*)(['"])(\.[^'"]+?)\.(ts|mts)\2/g

function targetExt(tsExt: string) {
  return tsExt === 'mts' ? 'mjs' : 'js'
}

// 源码遵守「相对导入必须写 .ts/.mts 扩展名」硬规则，且不使用模板字符串或非字面量动态 import；
// 三类说明符位置（from、import '...'、import('...')）覆盖全部模块边，不误伤普通字符串里的 .ts 文本。
export function rewriteRelativeImportSpecifiers(code: string) {
  return String(code)
    .replace(FROM_TS_RE, (_m, pre, q, stem, ext) => `${pre}${q}${stem}.${targetExt(ext)}${q}`)
    .replace(BARE_IMPORT_TS_RE, (_m, pre, q, stem, ext) => `${pre}${q}${stem}.${targetExt(ext)}${q}`)
    .replace(DYNAMIC_IMPORT_TS_RE, (_m, pre, q, stem, ext) => `${pre}${q}${stem}.${targetExt(ext)}${q}`)
}

function collectImportSpecifiers(code: string) {
  const specs: string[] = []
  const patterns = [
    /(?<![\w$'"./-])from\s+['"]([^'"]+)['"]/g,
    /(?<![\w$'"./-])import\s+['"]([^'"]+)['"]/g,
    /(?<![\w$'"./-])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    let match
    while ((match = re.exec(code))) specs.push(match[1])
  }
  return specs
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...walkFiles(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

// 构建后自检：1) 无残留 .ts/.mts 相对导入；2) 每条相对导入都精确指向暂存目录里真实存在的文件；
// 3) 所有非相对导入必须都是 node: 内置模块（运行时零外部依赖的端到端证明，而不只看 package.json）。
export function auditStagedModuleGraph(stagingDir: string) {
  const leftoverTs: string[] = []
  const missingEdges: string[] = []
  const externalBareImports: string[] = []
  let files = 0
  let relativeEdges = 0
  for (const sub of CODE_DIRS) {
    for (const file of walkFiles(path.join(stagingDir, sub))) {
      const ext = path.extname(file)
      if (ext !== '.js' && ext !== '.mjs') continue
      files += 1
      const code = readFileSync(file, 'utf8')
      for (const spec of collectImportSpecifiers(code)) {
        if (spec.startsWith('./') || spec.startsWith('../')) {
          relativeEdges += 1
          const label = `${path.relative(stagingDir, file)} -> ${spec}`
          if (/\.(ts|mts)$/.test(spec)) leftoverTs.push(label)
          const resolved = path.resolve(path.dirname(file), spec)
          if (!existsSync(resolved) || !statSync(resolved).isFile()) missingEdges.push(label)
        } else if (!spec.startsWith('node:') && !spec.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(spec) && !spec.startsWith('file:')) {
          externalBareImports.push(`${path.relative(stagingDir, file)} -> ${spec}`)
        }
      }
    }
  }
  const problems: string[] = []
  if (leftoverTs.length) problems.push(`残留 .ts/.mts 相对导入：\n  ${leftoverTs.slice(0, 20).join('\n  ')}`)
  if (missingEdges.length) problems.push(`相对导入目标不存在：\n  ${missingEdges.slice(0, 20).join('\n  ')}`)
  if (externalBareImports.length) problems.push(`出现非 node: 外部导入：\n  ${externalBareImports.slice(0, 20).join('\n  ')}`)
  if (problems.length) throw new Error(`npm 暂存包模块图审计未通过：\n${problems.join('\n')}`)
  return { files, relativeEdges }
}

function copySkillsFiltered(srcDir: string, dstDir: string) {
  mkdirSync(dstDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.npmignore' || SKIP_DIRS.has(entry.name)) continue
    const src = path.join(srcDir, entry.name)
    const dst = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      copySkillsFiltered(src, dst)
    } else if (entry.isFile()) {
      copyFileSync(src, dst)
    }
  }
}

export function buildNpmPackage({
  root = PACKAGE_ROOT,
  outDir = path.join(root, 'build', STAGING_BASENAME),
}: { root?: string, outDir?: string } = {}) {
  const resolvedRoot = path.resolve(root)
  const resolvedOut = path.resolve(outDir)
  // 防误删保护：本函数会清空重建目标目录，因此只允许目录 basename 精确为 npm-package。
  if (path.basename(resolvedOut) !== STAGING_BASENAME || resolvedOut === resolvedRoot) {
    throw new Error(`拒绝构建到非标准暂存目录：${resolvedOut}（目录名必须为 ${STAGING_BASENAME}）`)
  }
  rmSync(resolvedOut, { recursive: true, force: true })
  mkdirSync(resolvedOut, { recursive: true })

  let tsFiles = 0
  for (const sub of CODE_DIRS) {
    for (const file of walkFiles(path.join(resolvedRoot, sub))) {
      const rel = path.relative(path.join(resolvedRoot, sub), file)
      const ext = path.extname(file)
      if (ext !== '.ts' && ext !== '.mts' && ext !== '.mjs') {
        // 非 TS 静态资源（html/css/svg/json 等）原样拷贝；.map/.tsbuildinfo 不属于发布物。
        if (ext === '.map' || file.endsWith('.tsbuildinfo') || rel === 'mcp.json') continue
        const dest = path.join(resolvedOut, sub, rel)
        mkdirSync(path.dirname(dest), { recursive: true })
        copyFileSync(file, dest)
        try { chmodSync(dest, statSync(file).mode & 0o777) } catch { /* Windows 文件系统可能不支持完整 POSIX mode */ }
        continue
      }
      const source = readFileSync(file, 'utf8')
      const destRel = ext === '.ts'
        ? `${rel.slice(0, -3)}.js`
        : ext === '.mts'
          ? `${rel.slice(0, -4)}.mjs`
          : rel
      const output = ext === '.mjs'
        ? rewriteRelativeImportSpecifiers(source)
        : rewriteRelativeImportSpecifiers(stripTypescriptSource(source))
      const dest = path.join(resolvedOut, sub, destRel)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, output, 'utf8')
      if (sub === 'bin') {
        try { chmodSync(dest, 0o755) } catch { /* Windows 忽略 chmod */ }
      }
      tsFiles += 1
    }
  }

  copySkillsFiltered(path.join(resolvedRoot, 'skills'), path.join(resolvedOut, 'skills'))
  for (const doc of ['README.md', 'CHANGELOG.md', 'LICENSE']) {
    const src = path.join(resolvedRoot, doc)
    if (existsSync(src)) copyFileSync(src, path.join(resolvedOut, doc))
  }

  const pkg = JSON.parse(readFileSync(path.join(resolvedRoot, 'package.json'), 'utf8'))
  const stagedPkg: any = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    author: pkg.author,
    license: pkg.license,
    repository: pkg.repository,
    homepage: pkg.homepage,
    keywords: pkg.keywords,
    type: 'module',
    bin: { ...(pkg.bin ?? {}), geini: 'bin/geini-cli.mjs' },
    main: 'src/sdk.js',
    exports: {
      '.': './src/sdk.js',
      './sdk': './src/sdk.js',
      './core/*.js': './core/*.js',
      './core/*': './core/*.js',
      './package.json': './package.json',
    },
    engines: pkg.engines ?? { node: '>=22.18.0' },
    scripts: {},
    files: ['bin', 'src', 'core', 'web', 'mcp', 'skills', 'README.md', 'CHANGELOG.md', 'LICENSE'],
  }
  if (pkg.dependencies && Object.keys(pkg.dependencies).length) stagedPkg.dependencies = pkg.dependencies
  writeFileSync(path.join(resolvedOut, 'package.json'), JSON.stringify(stagedPkg, null, 2) + '\n', 'utf8')

  const graph = auditStagedModuleGraph(resolvedOut)
  return { outDir: resolvedOut, stagingPkg: stagedPkg, tsFiles, ...graph }
}

export function findNpmCli(env = process.env) {
  const candidates = [
    env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(String(candidate))) return String(candidate)
  }
  return null
}

export function runNpm(args: string[], { cwd = PACKAGE_ROOT, env = process.env } = {}) {
  const npmCli = findNpmCli(env)
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
    : process.platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
      : spawnSync('npm', args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error?.message ?? '',
  }
}

export function packStagingPackage({ stagingDir, packDir, env = process.env }: { stagingDir: string, packDir: string, env?: any }) {
  mkdirSync(packDir, { recursive: true })
  const pack = runNpm(['pack', '--json', '--ignore-scripts', '--pack-destination', packDir, '.'], { cwd: stagingDir, env })
  if (pack.status !== 0) {
    throw new Error(`暂存目录 npm pack 失败（退出码 ${pack.status}）：${pack.stderr || pack.stdout}\n${pack.error}`)
  }
  const start = pack.stdout.indexOf('[')
  const end = pack.stdout.lastIndexOf(']')
  if (start < 0 || end <= start) throw new Error(`npm pack 输出不是有效 JSON：${pack.stdout.slice(0, 500)}`)
  const info = JSON.parse(pack.stdout.slice(start, end + 1))[0]
  const tgzPath = path.join(packDir, info.filename)
  if (!existsSync(tgzPath)) throw new Error(`npm pack 报告成功但找不到 tarball：${tgzPath}`)
  return { info, tgzPath }
}

function argValue(flag: string, argv: string[]) {
  const idx = argv.indexOf(flag)
  return idx >= 0 ? argv[idx + 1] : undefined
}

export function main(argv = process.argv.slice(2)) {
  const outDir = argValue('--out', argv) ?? path.join(PACKAGE_ROOT, 'build', STAGING_BASENAME)
  const built = buildNpmPackage({ root: PACKAGE_ROOT, outDir })
  process.stdout.write(`build-npm-package: ${built.outDir}（${built.tsFiles} 个 TS 模块转 JS，${built.files} 个 JS 模块 / ${built.relativeEdges} 条相对导入边审计通过）\n`)
  if (argv.includes('--pack')) {
    const packDir = argValue('--pack-destination', argv) ?? path.join(PACKAGE_ROOT, 'build')
    const packed = packStagingPackage({ stagingDir: built.outDir, packDir })
    process.stdout.write(`pack:package: ${packed.tgzPath}（${(packed.info.size / 1024).toFixed(1)} KiB）\n`)
  }
  if (argv.includes('--publish')) {
    // 透传 publish 附加参数（如 --dry-run、--access、--tag、--registry），避免在脚本里重写 npm 参数语义。
    const separator = argv.indexOf('--')
    const forward = separator >= 0
      ? argv.slice(separator + 1)
      : argv.filter(a => a !== '--publish' && a !== outDir && !['--out'].includes(a) && !a.startsWith('--out='))
    const result = runNpm(['publish', '.', ...forward], { cwd: built.outDir })
    process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    if (result.status !== 0) {
      process.stderr.write(`publish:package 失败（退出码 ${result.status}）：${result.error}\n`)
      return result.status ?? 1
    }
  }
  return 0
}

function isInvokedAsEntry() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isInvokedAsEntry()) {
  try {
    process.exitCode = main()
  } catch (error) {
    process.stderr.write(`build-npm-package 失败：${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
