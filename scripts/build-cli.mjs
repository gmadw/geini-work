import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const entry = join(root, 'bin', 'geini.js')

// 单文件产物里没有磁盘上的 package.json：把当前版本号在编译期注入，
// 作为 src/version.js 的兜底值，仍然以 package.json 为唯一事实来源。
const buildVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? ''

const TARGETS = {
  'bun-windows-x64': { out: 'geini.exe', rg: 'rg.exe', host: 'win32' },
  'bun-windows-arm64': { out: 'geini-win-arm64.exe', rg: null, host: 'win32' },
  'bun-linux-x64': { out: 'geini-linux-x64', rg: 'rg-linux-x64', host: 'linux' },
  'bun-linux-arm64': { out: 'geini-linux-arm64', rg: 'rg-linux-arm64', host: 'linux' },
  'bun-darwin-x64': { out: 'geini-macos-x64', rg: 'rg-darwin-x64', host: 'darwin' },
  'bun-darwin-arm64': { out: 'geini-macos-arm64', rg: 'rg-darwin-arm64', host: 'darwin' },
}

function hostTarget() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  if (process.platform === 'win32') return `bun-windows-${arch}`
  if (process.platform === 'darwin') return `bun-darwin-${arch}`
  return `bun-linux-${arch}`
}

function findBun() {
  if (process.env.BUN && existsSync(process.env.BUN)) return process.env.BUN
  const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['bun'], { encoding: 'utf8' })
  const lines = (probe.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const hit = lines.find(line => /\.(exe|cmd|bat)$/i.test(line)) ?? lines[0]
  if (probe.status === 0 && hit && existsSync(hit)) return hit
  const fallback = process.platform === 'win32'
    ? join(process.env.APPDATA ?? '', 'npm', 'bun.cmd')
    : '/usr/local/bin/bun'
  return existsSync(fallback) ? fallback : null
}

const args = process.argv.slice(2)
const all = args.includes('--all')
const wanted = args.filter(arg => !arg.startsWith('--'))
const targets = all ? Object.keys(TARGETS) : wanted.length ? wanted : [hostTarget()]

const bun = findBun()
if (!bun) {
  console.error('geini: 找不到 bun，无法编译单文件可执行程序。')
  console.error('  安装：https://bun.sh  （或设置 BUN=/path/to/bun）')
  console.error('  不装 bun 也能用：node bin/geini.js <参数>')
  process.exit(1)
}

mkdirSync(dist, { recursive: true })

let built = 0
const failed = []
for (const target of targets) {
  const spec = TARGETS[target]
  if (!spec) {
    console.error(`geini: 未知目标 ${target}，可选：${Object.keys(TARGETS).join(', ')}`)
    process.exit(1)
  }
  const outfile = join(dist, spec.out)
  const argv = [
    'build', '--compile', '--target', target,
    '--define', `process.env.GEINI_BUILD_VERSION=${JSON.stringify(buildVersion)}`,
    entry, '--outfile', outfile,
  ]
  const result = /\.(cmd|bat)$/i.test(bun)
    ? spawnSync(`"${bun}" ${argv.map(piece => (piece.includes(' ') ? `"${piece}"` : piece)).join(' ')}`, {
        stdio: 'inherit',
        cwd: root,
        shell: true,
      })
    : spawnSync(bun, argv, { stdio: 'inherit', cwd: root })
  if (result.status !== 0 || !existsSync(outfile)) {
    if (result.error) console.error(`  ${target}: ${result.error.message}`)
    failed.push(target)
    continue
  }
  built++
  console.log(`ok  ${spec.out}`)
  const rgSource = spec.rg ? join(root, 'vendor', 'rg', spec.rg) : null
  if (rgSource && existsSync(rgSource)) {
    mkdirSync(join(dist, 'vendor', 'rg'), { recursive: true })
    copyFileSync(rgSource, join(dist, 'vendor', 'rg', spec.rg))
  }
}

if (failed.length) {
  console.error(`geini: 以下目标未能编译：${failed.join(', ')}`)
  console.error('  交叉编译需要联网下载目标平台运行时；也可以到对应平台（或 CI）上再跑一次本脚本。')
}
console.log(`geini: 完成 ${built}/${targets.length} 个目标，产物在 dist/`)
if (!built) process.exit(1)