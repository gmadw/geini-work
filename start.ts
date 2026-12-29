import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseArgs } from './src/cli.ts'
import { installGeiniCommand } from './src/install.ts'
import {
  installDisabled,
  isModelConfigured,
  needsModelConfig,
  needsRg,
  ripgrepTarget,
  runStartupPreflight,
  verifyChecksum,
} from './src/startup.ts'

// 仓库启动器：保留 installGeiniCommand 与 start.cmd 习惯用法。
// ripgrep / 模型预检与 npm 入口（bin/geini-cli.mjs）共用 src/startup.ts 的同一份实现。

export const ROOT = fileURLToPath(new URL('.', import.meta.url))
const ENTRY = path.join(ROOT, 'bin', 'geini.ts')

export {
  installDisabled,
  isModelConfigured,
  needsModelConfig,
  needsRg,
  ripgrepTarget,
  verifyChecksum,
}
export { ensureRg } from './src/startup.ts'

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
      cwd: process.env.GEINI_START_CWD || process.cwd(),
      stdio: 'inherit',
      windowsHide: true,
    })
    child.on('error', reject)
    child.on('close', code => resolve(code ?? 1))
  })
}

export async function main(argv = process.argv.slice(2), { log = console.log } = {}) {
  const args = argv.filter(arg => arg !== '--no-install')
  const opts = parseArgs(args)
  if (opts.help) return runNode(args)

  if (opts._[0] === 'install') {
    const result = await installGeiniCommand({ repoRoot: ROOT, entry: ENTRY, log, force: true })
    if (!result.ok) process.exitCode = 1
    return result.ok ? 0 : 1
  }

  if (!installDisabled() && !argv.includes('--no-install')) {
    await installGeiniCommand({ repoRoot: ROOT, entry: ENTRY, log })
  }

  await runStartupPreflight(args, { root: ROOT, entry: ENTRY, log })
  return runNode(args)
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  main().then(code => {
    if (typeof code === 'number' && code !== 0) process.exitCode = code
  }).catch(error => {
    process.stderr.write(`start: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
