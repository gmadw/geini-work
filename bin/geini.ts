import { main } from '../src/cli.ts'

// main() 的数字返回值就是进程退出码：只处理 rejection 会把子命令显式返回的失败码（如 dataset 零记录）吞成 0。
main(process.argv.slice(2)).then(code => {
  if (typeof code === 'number' && code !== 0) process.exitCode = code
}).catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`geini: ${message}\n`)
  process.exit(1)
})