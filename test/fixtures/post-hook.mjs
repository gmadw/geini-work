// PostToolUse 测试钩子：按工具名决定"替换结果"或"阻断结果"，
// 用来验证 post-execute 决策点真的能改变模型看到的内容。
let raw = ''
for await (const chunk of process.stdin) raw += chunk

let payload = {}
try {
  payload = JSON.parse(raw)
} catch {
  // 输入不是合法 JSON 就静默放行：钩子不该拖垮工具调用本身。
}

if (payload.tool_name === 'Write') {
  process.stdout.write(JSON.stringify({ replaceOutput: '被钩子替换的内容' }))
} else if (payload.tool_name === 'Glob') {
  process.stderr.write('glob 结果不可信')
  process.exit(2)
}
