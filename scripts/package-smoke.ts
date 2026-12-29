// 真实 npm 离线安装冒烟：
// 1) 从源码构建纯 JS 暂存包（规避 Node 拒绝剥离 node_modules 内 .ts 的平台规则）；
// 2) 在暂存目录执行真实 npm pack（核对文件清单与禁带运行时残留）；
// 3) 用全新空 npm 缓存 + --offline 全局安装 tarball 到隔离 prefix；
// 4) 直接调用 npm 生成的 bin shim（--version / --help / config 写入），验证不写 PATH 启动器；
// 5) 外部消费者 import 'geini-work'、'geini-work/sdk'、'geini-work/core/*'（裸名与 .js 扩展名两种写法）；
// 6) 验证包内内置技能发现、Skill 定位头与 references 读取、项目同名覆盖；
// 7) 拉起 node_modules 内打包后的 mcp/json.mjs 完成 MCP stdio initialize + tools/list；
// 8) 从安装目录启动 geini web 静态服务，验证 /app.ts 与 /core/*.ts 回落下发编译后的 JS。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { decodeProcessOutput } from '../src/process-utils.ts'
import {
  buildNpmPackage, packStagingPackage, runNpm,
} from './build-npm-package.ts'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function assertCondition(condition, message) {
  if (!condition) throw new Error(`package-smoke 断言失败：${message}`)
}

export async function runPackageSmoke({ keepTemp = process.env.GEINI_PACKAGE_SMOKE_KEEP === '1', log = console.log } = {}) {
  const rawBase = await mkdtemp(path.join(os.tmpdir(), 'geini-package-smoke-'))
  const base = realpathSync(rawBase)
  const startedAt = Date.now()
  try {
    const pkg = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    const stagingDir = path.join(base, 'npm-package')
    const packDir = path.join(base, 'pack')
    const prefixDir = path.join(base, 'prefix')
    const workspaceDir = path.join(base, 'workspace')
    const fakeHome = path.join(base, 'home')
    const fakeLocalAppData = path.join(fakeHome, 'appdata-local')
    const fakeWindowsApps = path.join(fakeLocalAppData, 'Microsoft', 'WindowsApps')
    mkdirSync(prefixDir, { recursive: true })
    mkdirSync(workspaceDir, { recursive: true })
    mkdirSync(fakeWindowsApps, { recursive: true })

    const built = buildNpmPackage({ root: PACKAGE_ROOT, outDir: stagingDir })
    assertCondition(built.files > 400 && built.relativeEdges > 1000, `暂存模块图规模异常：${JSON.stringify(built)}`)

    const isolatedPackCache = path.join(base, 'npm-cache-pack')
    mkdirSync(isolatedPackCache, { recursive: true })
    const packed = packStagingPackage({
      stagingDir,
      packDir,
      env: { ...process.env, npm_config_cache: isolatedPackCache },
    })
    const { info, tgzPath } = packed
    const packedPaths = info.files.map(item => {
      const rel = String(item.path).replace(/\\/g, '/')
      return rel.startsWith('package/') ? rel : `package/${rel}`
    })
    const relPaths = packedPaths.map(p => p.slice('package/'.length))
    for (const required of [
      'bin/geini-cli.mjs', 'bin/geini.js', 'src/sdk.js', 'src/startup.js', 'src/skills.js',
      'core/math-expr.js', 'mcp/json.mjs', 'mcp/_lib/server.mjs',
      'README.md', 'CHANGELOG.md', 'LICENSE',
      'skills/skill-creator/SKILL.md', 'skills/skill-creator/scripts/lint-skill.js',
      'skills/skill-creator/references/anti-patterns.md',
      'skills/deep-research/SKILL.md', 'skills/skill-vetter/SKILL.md',
    ]) {
      assertCondition(packedPaths.includes(`package/${required}`), `tarball 缺少必需文件：package/${required}`)
    }
    assertCondition(!relPaths.some(p => /\.(ts|mts)$/.test(p) && /^(bin|src|core|web|mcp)\//.test(p)),
      `tarball 代码目录仍混入 .ts/.mts（Node 会拒绝在 node_modules 剥离类型）：${relPaths.filter(p => /\.(ts|mts)$/.test(p) && /^(bin|src|core|web|mcp)\//.test(p)).slice(0, 5).join(', ')}`)
    assertCondition(!relPaths.includes('start.ts'), 'tarball 不应包含源码仓库专用的 start.ts')
    for (const forbidden of [/(^|\/)node_modules\//, /(^|\/)\.git\//, /(^|\/)\.geini\//, /(^|\/)\.workspace(\/|$)/]) {
      assertCondition(!relPaths.some(p => forbidden.test(p)), `tarball 混入禁带路径（匹配 ${forbidden}）`)
    }

    const isolatedInstallCache = path.join(base, 'npm-cache-install')
    mkdirSync(isolatedInstallCache, { recursive: true })
    const installEnv = {
      ...process.env,
      npm_config_cache: isolatedInstallCache,
      npm_config_loglevel: 'error',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    }
    const install = runNpm([
      'install', '--global', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefixDir, tgzPath,
    ], { cwd: prefixDir, env: installEnv })
    assertCondition(install.status === 0, `npm 离线全局安装失败（退出码 ${install.status}）：${install.stderr || install.stdout}\n${install.error}`)

    const installedCandidates = [
      path.join(prefixDir, 'node_modules', pkg.name),
      path.join(prefixDir, 'lib', 'node_modules', pkg.name),
    ]
    const installedDir = installedCandidates.find(dir => existsSync(path.join(dir, 'package.json')))
    assertCondition(Boolean(installedDir), `离线安装后找不到包目录：${installedCandidates.join(', ')}`)

    const shimCandidates = process.platform === 'win32'
      ? [path.join(prefixDir, 'geini.cmd'), path.join(prefixDir, 'bin', 'geini.cmd')]
      : [path.join(prefixDir, 'bin', 'geini')]
    const shimPath = shimCandidates.find(p => existsSync(p))
    assertCondition(Boolean(shimPath), `找不到 npm 生成的 bin shim：${shimCandidates.join(', ')}`)

    const installedPkg = JSON.parse(await readFile(path.join(installedDir, 'package.json'), 'utf8'))
    assertCondition(installedPkg.version === pkg.version, `安装版本不一致：${installedPkg.version} != ${pkg.version}`)
    assertCondition(installedPkg.main === 'src/sdk.js' && installedPkg.exports?.['.'] === './src/sdk.js',
      `安装包 SDK 入口必须指向纯 JS：main=${installedPkg.main}, exports['.']=${installedPkg.exports?.['.']}`)
    assertCondition(installedPkg.bin?.geini === 'bin/geini-cli.mjs', `安装包 bin 映射异常：${JSON.stringify(installedPkg.bin)}`)
    assertCondition(!installedPkg.dependencies || Object.keys(installedPkg.dependencies).length === 0, '安装包不得引入运行时 dependencies')
    assertCondition(!installedPkg.scripts?.prepack && !installedPkg.scripts?.postinstall, '安装包不得携带 pack/install 生命周期脚本')
    assertCondition(existsSync(path.join(installedDir, 'src', 'sdk.js')) && !existsSync(path.join(installedDir, 'src', 'sdk.ts')),
      '安装目录应只有编译后的 src/sdk.js，不应残留 src/sdk.ts')
    assertCondition(!existsSync(path.join(installedDir, 'bin', 'geini.ts')) && existsSync(path.join(installedDir, 'bin', 'geini.js')),
      '安装目录 bin 应为编译后的 geini.js，不含 geini.ts')
    const cliMjs = await readFile(path.join(installedDir, 'bin', 'geini-cli.mjs'), 'utf8')
    assertCondition(cliMjs.startsWith('#!'), '安装后 bin/geini-cli.mjs 必须带 shebang')
    assertCondition(existsSync(path.join(installedDir, 'skills', 'skill-creator', 'references', 'anti-patterns.md')),
      '安装后 skill-creator 的 references 文件缺失')

    const cleanEnv: Record<string, any> = {
      ...process.env,
      GEINI_HOME: fakeHome,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      LOCALAPPDATA: fakeLocalAppData,
      APPDATA: path.join(fakeHome, 'appdata-roaming'),
      GEINI_MODEL_REGISTRY: path.join(fakeHome, 'registry.json'),
      GEINI_RG: process.execPath,
      NO_COLOR: '1',
    }
    delete cleanEnv.GEINI_CONFIG_FILE
    delete cleanEnv.GEINI_NO_INSTALL
    delete cleanEnv.npm_config_prefix

    const runShim = args => {
      if (process.platform === 'win32') {
        const inner = `"${shimPath}" ${args.map(a => `"${a}"`).join(' ')}`
        const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${inner}"`], {
          cwd: workspaceDir, env: cleanEnv, windowsHide: true, windowsVerbatimArguments: true, timeout: 90_000,
        })
        return {
          status: r.status,
          stdout: decodeProcessOutput(r.stdout ?? Buffer.alloc(0)),
          stderr: decodeProcessOutput(r.stderr ?? Buffer.alloc(0)),
        }
      }
      return spawnSync(shimPath, args, { cwd: workspaceDir, env: cleanEnv, encoding: 'utf8', windowsHide: true, timeout: 90_000 })
    }

    const ver = runShim(['--version'])
    assertCondition(ver.status === 0 && ver.stdout.includes(`${pkg.name} ${pkg.version}`),
      `安装后 shim --version 异常（退出码 ${ver.status}）：${ver.stderr || ver.stdout}`)
    const help = runShim(['--help'])
    assertCondition(help.status === 0 && help.stdout.includes('coding agent'),
      `安装后 shim --help 异常（退出码 ${help.status}）：${help.stderr || help.stdout.slice(0, 300)}`)
    const cfgSet = runShim(['config', '--set', 'tui=false'])
    assertCondition(cfgSet.status === 0, `安装后 shim config --set 失败（退出码 ${cfgSet.status}）：${cfgSet.stderr || cfgSet.stdout}`)
    const savedConfig = JSON.parse(await readFile(path.join(fakeHome, 'config.json'), 'utf8'))
    assertCondition(savedConfig.tui === false, `config --set 未真实写入隔离配置：${JSON.stringify(savedConfig).slice(0, 200)}`)
    assertCondition(!existsSync(path.join(fakeWindowsApps, 'geini.cmd')), 'npm 入口不得往 PATH 目录写入 geini.cmd 启动器')

    // 外部消费者从 node_modules 所在目录的真实 ESM 解析运行，不借助相对路径绕过 exports。
    const nodeModulesDir = path.dirname(installedDir)
    const consumerFile = path.join(path.dirname(nodeModulesDir), 'consumer.mjs')
    await writeFile(consumerFile, `
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as sdk from 'geini-work'
import * as sdkAlias from 'geini-work/sdk'
import { evaluateExpression } from 'geini-work/core/math-expr'
import { evaluateExpression as evaluateJs } from 'geini-work/core/math-expr.js'
import { queryJsonText } from 'geini-work/core/json-query'
import { queryJsonText as queryJs } from 'geini-work/core/json-query.js'

for (const key of ['Agent', 'Session', 'createRuntime', 'shutdownRuntime', 'loadConfig', 'createHostAgent']) {
  assert.equal(typeof sdk[key], 'function', 'SDK 缺少导出 ' + key)
  assert.equal(sdk[key], sdkAlias[key], 'geini-work 与 geini-work/sdk 导出实现不一致：' + key)
}
assert.equal(evaluateExpression, evaluateJs)
assert.equal(queryJsonText, queryJs)
const value = evaluateExpression('6*7')
assert.equal(typeof value === 'number' ? value : value?.value, 42)
assert.equal(JSON.parse(queryJsonText('{"agent":"geini"}')).agent, 'geini')
const require = createRequire(import.meta.url)
assert.equal(require('geini-work/package.json').version, ${JSON.stringify(pkg.version)})
process.stdout.write('CONSUMER_OK\\n')
`, 'utf8')
    const consumerRun = spawnSync(process.execPath, [consumerFile], {
      cwd: workspaceDir, env: cleanEnv, encoding: 'utf8', windowsHide: true, timeout: 60_000,
    })
    assertCondition(consumerRun.status === 0 && consumerRun.stdout.includes('CONSUMER_OK'),
      `外部消费者包名导入失败（退出码 ${consumerRun.status}）：\n${consumerRun.stderr}\n${consumerRun.stdout}`)

    // 包内技能闭环、MCP 子进程与 Web 静态层在真实安装目录下实测（独立子进程加载全新 env）。
    const probeFile = path.join(path.dirname(nodeModulesDir), 'runtime-probe.mjs')
    const skillsUrl = pathToFileURL(path.join(installedDir, 'src', 'skills.js')).href
    const processUtilsUrl = pathToFileURL(path.join(installedDir, 'src', 'process-utils.js')).href
    const webServerUrl = pathToFileURL(path.join(installedDir, 'src', 'web-server.js')).href
    await writeFile(probeFile, `
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const installedDir = ${JSON.stringify(installedDir)}
const workspaceDir = ${JSON.stringify(workspaceDir)}
const { loadSkills, createSkillTool } = await import(${JSON.stringify(skillsUrl)})
const { terminateProcessTree } = await import(${JSON.stringify(processUtilsUrl)})

// 1. 默认 bundledSkillsDir() 在 node_modules 内定位到包内 skills/。
const fakeAgentsHome = path.join(workspaceDir, 'agents-home')
let skills = await loadSkills({ cwd: workspaceDir, agentsHome: fakeAgentsHome })
for (const name of ['skill-creator', 'deep-research', 'skill-vetter']) {
  assert.ok(skills.has(name), '安装包内置技能未被发现：' + name)
}
const skillTool = createSkillTool(skills)
const skillOut = await skillTool.run({ name: 'skill-creator' })
assert.match(skillOut, /Location:/)
assert.match(skillOut, /Base directory:/)
const baseDirLine = skillOut.split('\\n').find(line => line.startsWith('Base directory: '))
assert.ok(baseDirLine, 'Skill 输出缺少 Base directory 行')
const skillBase = baseDirLine.slice('Base directory: '.length).trim()
assert.ok(skillBase.startsWith(installedDir), '技能 Base directory 不在安装包内：' + skillBase)
const refText = await readFile(path.join(skillBase, 'references', 'anti-patterns.md'), 'utf8')
assert.ok(refText.trim().length > 50, 'references/anti-patterns.md 内容为空')

// 项目同名技能覆盖内置技能。
const projectSkillDir = path.join(workspaceDir, 'skills', 'deep-research')
await mkdir(projectSkillDir, { recursive: true })
await writeFile(path.join(projectSkillDir, 'SKILL.md'), '---\\nname: deep-research\\ndescription: workspace override marker\\n---\\n\\nOVERRIDDEN_BODY\\n')
skills = await loadSkills({ cwd: workspaceDir, agentsHome: fakeAgentsHome })
const overrideOut = await createSkillTool(skills).run({ name: 'deep-research' })
assert.ok(overrideOut.includes('OVERRIDDEN_BODY'), '项目同名技能未覆盖包内内置技能')

// 2. node_modules 内的打包 MCP 服务器（.mjs + _lib/*.mjs）真实 stdio 握手与 tools/list。
const mcpChild = spawn(process.execPath, [path.join(installedDir, 'mcp', 'json.mjs')], {
  stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: process.env,
})
let mcpBuf = ''
let stderrBuf = ''
let mcpDone = false
const mcpPromise = new Promise((resolve, reject) => {
  let gotInit = false
  let gotTools = false
  const timer = setTimeout(() => {
    if (!mcpDone) reject(new Error('MCP 子进程握手超时：' + stderrBuf.slice(-500)))
  }, 10_000)
  mcpChild.stdout.on('data', chunk => {
    mcpBuf += chunk.toString('utf8')
    const lines = mcpBuf.split('\\n')
    mcpBuf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (msg.id === 1 && msg.result?.serverInfo) {
        gotInit = true
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n')
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\\n')
      }
      if (msg.id === 2 && Array.isArray(msg.result?.tools) && msg.result.tools.length > 0) gotTools = true
    }
    if (gotInit && gotTools && !mcpDone) {
      mcpDone = true
      clearTimeout(timer)
      resolve()
    }
  })
  mcpChild.stderr.on('data', chunk => { stderrBuf += chunk.toString('utf8') })
  mcpChild.on('exit', code => {
    if (!mcpDone) {
      clearTimeout(timer)
      reject(new Error('MCP 子进程提前退出 code=' + code + ' stderr=' + stderrBuf.slice(-500)))
    }
  })
})
try {
  mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } }) + '\\n')
  await mcpPromise
} finally {
  terminateProcessTree(mcpChild)
}

// 3. 安装包内启动 Web 服务：index.html 引用的 /app.ts 与 /core/math-expr.ts 回落下发编译后的 .js。
const { startWebServer } = await import(${JSON.stringify(webServerUrl)})
const web = await startWebServer({
  cwd: workspaceDir,
  config: { permissionMode: 'default' },
  host: '127.0.0.1',
  port: 0,
  cronScheduler: false,
})
try {
  const indexRes = await fetch(web.url + '/')
  assert.equal(indexRes.status, 200)
  const appRes = await fetch(web.url + '/app.ts')
  assert.equal(appRes.status, 200)
  assert.match(appRes.headers.get('content-type') || '', /javascript/)
  assert.equal(await appRes.text(), await readFile(path.join(installedDir, 'web', 'app.js'), 'utf8'))
  const coreRes = await fetch(web.url + '/core/math-expr.ts')
  assert.equal(coreRes.status, 200)
  assert.equal(await coreRes.text(), await readFile(path.join(installedDir, 'core', 'math-expr.js'), 'utf8'))
} finally {
  await web.close()
}
process.stdout.write('RUNTIME_PROBE_OK\\n')
`, 'utf8')
    const probeRun = spawnSync(process.execPath, [probeFile], {
      cwd: workspaceDir, env: cleanEnv, encoding: 'utf8', windowsHide: true, timeout: 90_000,
    })
    assertCondition(probeRun.status === 0 && probeRun.stdout.includes('RUNTIME_PROBE_OK'),
      `安装包运行时探针失败（退出码 ${probeRun.status}）：\n${probeRun.stderr}\n${probeRun.stdout}`)

    // 包内携带的 skill-creator lint 脚本可以直接对包内技能运行。
    const lintScript = path.join(installedDir, 'skills', 'skill-creator', 'scripts', 'lint-skill.js')
    const lintRun = spawnSync(process.execPath, [lintScript, path.join(installedDir, 'skills', 'skill-creator')], {
      cwd: workspaceDir, env: cleanEnv, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    })
    assertCondition(lintRun.status === 0, `安装包内 lint-skill.js 校验 skill-creator 失败：${lintRun.stderr || lintRun.stdout}`)

    log(`package-smoke: ${pkg.name}@${pkg.version} tarball=${tgzPath} 暂存编译(${built.files} JS 模块) → npm pack → 离线全局安装 → bin shim / SDK & core exports / 内置技能与引用 / MCP .mjs / Web 静态资源 / lint 脚本 全部通过（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`)
    return { ok: true, tgzPath, elapsedMs: Date.now() - startedAt }
  } finally {
    if (!keepTemp) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPackageSmoke().catch(error => {
    process.stderr.write(`package-smoke: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
