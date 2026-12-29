#!/usr/bin/env node
// geini-work 的 npm 可执行入口（package.json 的 bin.geini）。
// 真实职责，而非薄转发：
//  1) 在加载任何 .ts 之前用纯 JS 拦截 Node < 22.18（原生类型剥离不可用时的崩溃会变成可执行的升级提示）；
//  2) 运行共享预检（ripgrep 按需准备/用户缓存回退 + 模型配置检查），绝不写 PATH 启动器抢 npm 的 bin 链接；
//  3) 在当前进程直接调用 src/cli.ts 的 main()，信号、TTY、stdin 与退出码无二次 fork 损耗直达用户进程。

import { realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const MIN_NODE_MAJOR = 22
export const MIN_NODE_MINOR = 18

export function nodeVersionSupported(versionText) {
  const match = String(versionText ?? '').match(/^v?(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR)
}

export async function runGeiniCli(argv = process.argv.slice(2)) {
  const args = argv.filter(arg => arg !== '--no-install')
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const entry = fileURLToPath(import.meta.url)

  const { runStartupPreflight } = await import('../src/startup.ts')
  await runStartupPreflight(args, {
    root: pkgRoot,
    entry,
    log: line => process.stdout.write(`${line}\n`),
  })

  const { main } = await import('../src/cli.ts')
  const code = await main(args)
  return typeof code === 'number' && Number.isFinite(code) ? code : 0
}

// npm 在 POSIX 上用符号链接暴露 bin（prefix/bin/geini -> .../bin/geini-cli.mjs）：
// process.argv[1] 是链接路径，import.meta.url 是 realpath，两边都比对 realpath 才能正确识别主入口。
function isInvokedAsEntry() {
  if (!process.argv[1]) return true
  try {
    return realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

if (isInvokedAsEntry()) {
  if (!nodeVersionSupported(process.versions.node)) {
    process.stderr.write(
      `geini: 需要 Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0（依赖原生 TypeScript 类型剥离），当前版本为 ${process.version}。请先升级 Node.js。\n`,
    )
    process.exitCode = 1
  } else {
    runGeiniCli().then(code => {
      if (code !== 0) process.exitCode = code
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`geini: ${message}\n`)
      process.exitCode = 1
    })
  }
}
