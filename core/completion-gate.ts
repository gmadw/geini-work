// 完成闸门：模型可以宣布"做完了"，但宿主必须先看到验证证据。
// 只拦"改过文件、改完之后一次验证都没跑"的收尾；纯问答与只读调研不在此列。

export const COMPLETION_GATE_NUDGE = [
  '[harness] 本轮改过文件，但改完之后还没有拿到通过的验证证据（Verify 结论 overall=pass，或真实测试 / lint / 构建命令成功退出）。',
  '注意：echo/cat/type 命令里带 test 字样、或 Verify 结论为 fail/unknown 都不算验证通过。请用 Bash 实际运行项目的测试、lint 或构建命令，或用 Verify 核实代码事实并取得 pass 结论。',
  '如果这个改动确实不需要验证，就在最终回复里写明具体理由。宿主会把"已验证 / 未验证"记进账本，理由要写给之后接手的人看。',
].join('')

// writes / lastWriteSeq 都由宿主从工具结果按执行顺序统计，不读模型自述。
// 第一轮只提醒（nudge），第二轮仍无证据就接受但记账（unverified）——闸门不能把任务锁死。
export function gateCompletion({ writes = 0, lastWriteSeq = 0, lastVerifySeq = 0, nudged = false }: any = {}) {
  if (writes <= 0) return { action: 'accept', verified: null }
  if (lastVerifySeq >= lastWriteSeq) return { action: 'accept', verified: true }
  return nudged ? { action: 'unverified', verified: false } : { action: 'nudge', verified: false }
}

// 把 shell 命令按引号外的控制符切成命令段，并记录每段之后的控制符。
// 命令的退出码由最后执行的段决定：被 `|| true`、`; exit 0`、管道或后台吞掉的验证
// 即使命令本身成功退出也不能算证据。
function parseShellSegments(command) {
  const segments = []
  let tokens = []
  let token = ''
  let quote = null
  let tokenStarted = false

  const pushToken = () => {
    if (tokenStarted) tokens.push(token)
    token = ''
    tokenStarted = false
  }
  const pushSegment = opAfter => {
    pushToken()
    if (tokens.length) segments.push({ tokens, opAfter })
    tokens = []
  }

  const text = String(command ?? '')
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        token += text[i + 1]
        i += 1
        tokenStarted = true
        continue
      }
      if (ch === quote) quote = null
      else token += ch
      tokenStarted = true
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      token += text[i + 1]
      i += 1
      tokenStarted = true
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      tokenStarted = true
      continue
    }
    if (/\s/.test(ch)) {
      if (ch === '\n') pushSegment(';')
      else pushToken()
      continue
    }
    if (ch === ';') {
      pushSegment(';')
      continue
    }
    if (ch === '&') {
      // 2>&1 之类重定向里的 & 不是命令分隔符。
      if (text[i - 1] === '>' || text[i - 1] === '<') {
        token += ch
        tokenStarted = true
        continue
      }
      if (text[i + 1] === '&') {
        pushSegment('&&')
        i += 1
      } else {
        pushSegment('&')
      }
      continue
    }
    if (ch === '|') {
      if (text[i + 1] === '|') {
        pushSegment('||')
        i += 1
      } else {
        pushSegment('|')
      }
      continue
    }
    token += ch
    tokenStarted = true
  }
  pushSegment(null)
  return segments
}

function commandBasename(token) {
  return String(token ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.(?:cmd|exe|bat|ps1)$/i, '')
}

// 取首个位置参数，跳过 --flag 以及少量带值的全局选项。
function positionalArgs(args, valueFlags = new Set()) {
  const out = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg.startsWith('-')) {
      const name = arg.split('=')[0]
      if (valueFlags.has(name) && !arg.includes('=')) i += 1
      continue
    }
    out.push(arg)
  }
  return out
}

function matchScriptTaskScript(args, valueFlags) {
  const pos = positionalArgs(args, valueFlags)
  const head = (pos[0] ?? '').toLowerCase()
  if (head === 'test') return true
  if (head !== 'run' && head !== 'run-script') return false
  return /^(?:test|verify|lint|typecheck|type-check|check|build)(?::.*)?$/i.test(pos[1] ?? '')
}

// 这些参数让测试/检查运行器只打印帮助、版本、用例清单或只做收集/编译/空跑，并不真正执行断言。
const NON_EXEC_LONG_FLAGS = new Set([
  '--help', '--version', '--collect-only', '--listtests', '--list-tests', '--list',
  '--no-run', '--dry-run', '--showconfig', '--show-config',
])
// 短选项区分大小写：pytest 的 -v 是 verbose（真跑测试），-V 才是版本号；Go 的 -list 同样不执行测试。
const NON_EXEC_SHORT_FLAGS = new Set(['-h', '-V', '-list'])

function hasNonExecutionFlag(args) {
  return args.some(raw => {
    const name = String(raw).split('=')[0]
    return NON_EXEC_LONG_FLAGS.has(name.toLowerCase()) || NON_EXEC_SHORT_FLAGS.has(name)
  })
}

function isRunnerSegment(segment) {
  let tokens = [...segment]
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? '')) tokens = tokens.slice(1)
  if (!tokens.length) return false
  if (hasNonExecutionFlag(tokens.slice(1))) return false

  // npx / bunx 等执行器只负责拉起真实运行器，剥掉外壳继续判断。
  const head = commandBasename(tokens[0])
  if (['npx', 'pnpx', 'bunx', 'uvx'].includes(head)) {
    const rest = tokens.slice(1)
    const firstNonFlag = rest.findIndex(arg => !arg.startsWith('-'))
    return firstNonFlag >= 0 ? isRunnerSegment(rest.slice(firstNonFlag)) : false
  }
  if (head === 'sudo' || head === 'env') {
    let rest = tokens.slice(1)
    if (head === 'env') while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? '')) rest = rest.slice(1)
    const firstNonFlag = rest.findIndex(arg => !arg.startsWith('-'))
    return firstNonFlag >= 0 ? isRunnerSegment(rest.slice(firstNonFlag)) : false
  }

  const args = tokens.slice(1)
  const pkgValueFlags = new Set(['--prefix', '--dir', '-C', '--workspace'])
  if (head === 'npm' || head === 'pnpm' || head === 'yarn') return matchScriptTaskScript(args, pkgValueFlags)
  if (head === 'bun') return matchScriptTaskScript(args, pkgValueFlags)

  if (head === 'node' || head === 'nodejs') {
    if (args.some(arg => ['-e', '--eval', '-p', '--print'].includes(arg) || arg.startsWith('--eval='))) return false
    if (args.some(arg => arg === '--test' || arg.startsWith('--test-'))) return true
    const script = args.find(arg => !arg.startsWith('-')) ?? ''
    return /(?:^|[\\/])(?:tests?|__tests__)(?:[\\/]|$)/i.test(script) || /\.(?:test|spec)\.[cm]?[jt]s$/i.test(script)
  }

  if (/^python\d*(?:\.\d+)?$/.test(head) || head === 'py') {
    return args[0] === '-m' && ['pytest', 'unittest'].includes(args[1])
  }

  if (['pytest', 'py.test', 'vitest', 'jest', 'mocha', 'ava', 'karma', 'tsc', 'eslint', 'stylelint', 'mypy', 'pyright', 'flake8', 'pylint', 'golangci-lint'].includes(head)) {
    return true
  }
  if (head === 'playwright') return args.includes('test')
  if (head === 'prettier') return args.includes('--check')
  if (head === 'biome') return positionalArgs(args).some(arg => ['check', 'ci', 'lint'].includes(arg))
  if (head === 'ruff') return positionalArgs(args).some(arg => ['check', 'format'].includes(arg)) && (args.includes('check') || args.includes('--check'))
  if (head === 'go') return ['test', 'vet'].includes(positionalArgs(args)[0])
  if (head === 'cargo') return ['test', 'check', 'clippy'].includes(positionalArgs(args)[0])
  if (['make', 'gmake', 'mingw32-make'].includes(head)) {
    return positionalArgs(args).some(arg => /^(?:test|tests|check|lint|build|verify)$/i.test(arg))
  }
  if (['mvn', 'mvnw'].includes(head)) return positionalArgs(args).some(arg => /^(?:test|verify)$/i.test(arg))
  if (['gradle', 'gradlew'].includes(head)) return positionalArgs(args).some(arg => /(?:test|check|build)$/i.test(arg))
  if (head === 'dotnet') return ['test', 'build'].includes(positionalArgs(args)[0])

  return false
}

// 判断 Bash 命令是否实际调用了测试 / lint / 构建 / 类型检查运行器。
// 退出码是否为 0 由调用方结合工具结果的 is_error 判断；这里只剔除 echo/cat/type 等伪验证命令，
// 以及退出码会被后续 `|| true` / `; exit 0` / 管道 / 后台掩盖的验证段。
export function isVerificationCommand(command) {
  return parseShellSegments(command).some(segment => {
    if (segment.opAfter !== null && segment.opAfter !== '&&') return false
    return isRunnerSegment(segment.tokens)
  })
}

// 把 `CI=1 npm.cmd test` / `env CI=1 npm test` 归一成可比较的 argv，剥离环境变量与可执行文件路径/后缀差异。
function normalizeRunnerTokens(tokens) {
  let rest = [...tokens]
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? '')) rest = rest.slice(1)
  if (commandBasename(rest[0]) === 'env') {
    rest = rest.slice(1)
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? '')) rest = rest.slice(1)
  }
  if (!rest.length) return []
  return [commandBasename(rest[0]), ...rest.slice(1)]
}

// 成功链（&& 串联或末段）上真正执行验证的规范化 argv 段，供验收命令覆盖判断按 argv 比较而非子串匹配。
export function verificationCommandSegments(command) {
  return parseShellSegments(command)
    .filter(segment => (segment.opAfter === null || segment.opAfter === '&&') && isRunnerSegment(segment.tokens))
    .map(segment => normalizeRunnerTokens(segment.tokens))
}

// 从 Verify 工具的文本报告里取机器可读 overall 结论（DETAIL 行优先，报告标题兜底）。
export function verifyReportOverall(content) {
  const text = typeof content === 'string' ? content : ''
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line.startsWith('DETAIL ')) continue
    try {
      const overall = JSON.parse(line.slice(7))?.overall
      if (overall === 'pass' || overall === 'fail' || overall === 'unknown') return overall
    } catch {
      // DETAIL 行被截断或损坏时继续尝试报告标题。
    }
  }
  const header = text.match(/^Verify[：:]\s*(pass|fail|unknown)(?=\s|（|\()/m)
  return header ? header[1] : 'unknown'
}
