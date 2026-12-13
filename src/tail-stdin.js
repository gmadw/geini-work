
// 由 src/shell-command.js 在 cmd.exe 管道中调用：不依赖 Unix tail 或 PowerShell。
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  input += chunk
})
process.stdin.on('end', () => {
  const count = Math.max(1, Number(process.argv[2]) || 10)
  const normalized = input.replace(/\r?\n$/, '')
  const lines = normalized ? normalized.split(/\r?\n/) : []
  process.stdout.write(lines.slice(-count).join('\n') + (lines.length ? '\n' : ''))
})
