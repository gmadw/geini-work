
import assert from 'node:assert/strict'

import { normalizeShellCommand } from '../src/shell-command.ts'
import { detectShell, findGitBash, looksLikeCmdCommand, selectShell } from '../src/shell-runtime.ts'
import { executeTool, TOOL_BY_NAME } from '../src/tools.ts'
import { buildRuntimeContextParts } from '../src/system-prompt.ts'

let passed = 0
let failed = 0

async function check(name, run) {
  try {
    await run()
    passed += 1
    console.log(`ok ${passed + failed} - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok ${passed + failed} - ${name}`)
    console.error(error?.stack ?? error)
  }
}

await check('Git Bash detection uses real paths and excludes the WSL stub', () => {
  const explicit = findGitBash({
    env: { GEINI_GIT_BASH: 'D:\\Git\\bin\\bash.exe' },
    exists: file => file === 'D:\\Git\\bin\\bash.exe',
    locate: () => [],
  })
  assert.equal(explicit, 'D:\\Git\\bin\\bash.exe')

  const derived = findGitBash({
    env: {},
    exists: file => file === 'C:\\Program Files\\Git\\bin\\bash.exe',
    locate: command => command === 'git' ? ['C:\\Program Files\\Git\\cmd\\git.exe'] : [],
  })
  assert.equal(derived, 'C:\\Program Files\\Git\\bin\\bash.exe')

  const wsl = findGitBash({
    env: {},
    exists: () => true,
    locate: command => command === 'bash' ? ['C:\\Windows\\System32\\bash.exe'] : [],
  })
  assert.equal(wsl, null)
})

await check('2>&1 / >&2 重定向不会被当成 cmd 单 & 分隔符', () => {
  assert.equal(looksLikeCmdCommand('python -m pip uninstall gguf -y --quiet 2>&1 | tail -2; rm -f x'), false)
  assert.equal(looksLikeCmdCommand('node a.js 2>&1'), false)
  assert.equal(looksLikeCmdCommand('echo x >&2'), false)
  assert.equal(looksLikeCmdCommand('echo a & echo b'), true)
  assert.equal(looksLikeCmdCommand('echo a&echo b'), true)
  assert.equal(looksLikeCmdCommand('echo ok 2>nul'), true)
  assert.equal(looksLikeCmdCommand('dir .'), true)
})

await check('auto selects Git Bash for POSIX and cmd for Windows syntax', () => {
  if (process.platform !== 'win32') return
  const detected = detectShell()
  if (!detected.gitBash) return
  assert.equal(selectShell('ls -la .').kind, 'git-bash')
  assert.equal(selectShell('printf "x" | tail -1').kind, 'git-bash')
  assert.equal(selectShell('python -m pip uninstall gguf -y --quiet 2>&1 | tail -2; echo done').kind, 'git-bash')
  assert.equal(selectShell('dir .').kind, 'cmd')
  assert.equal(selectShell('echo ok 2>nul').kind, 'cmd')
  assert.equal(selectShell('"D:\\TOOL\\app\\native-image.cmd" --version').kind, 'cmd')
  assert.equal(selectShell('ls -la .', { requested: 'cmd' }).kind, 'cmd')
  assert.equal(selectShell('dir .', { requested: 'git-bash' }).kind, 'git-bash')
})

await check('cmd fallback normalization remains narrow and predictable', () => {
  assert.equal(normalizeShellCommand('ls', 'win32'), 'dir')
  assert.equal(normalizeShellCommand('ls -l .', 'win32'), 'dir .')
  assert.equal(normalizeShellCommand('ls -la D:\\TOOL\\filemfind', 'win32'), 'dir /a D:\\TOOL\\filemfind')
  assert.match(normalizeShellCommand('echo hello | tail -5', 'win32'), /tail-stdin\.ts" 5$/)
  assert.match(normalizeShellCommand('echo hello | tail -n 2', 'win32'), /tail-stdin\.ts" 2$/)
  assert.equal(normalizeShellCommand('echo ls', 'win32'), 'echo ls')
  assert.equal(normalizeShellCommand('Get-ChildItem', 'win32'), 'Get-ChildItem')
  assert.equal(normalizeShellCommand('ls -la .', 'linux'), 'ls -la .')
})

await check('runtime prompt and tool schema expose Git Bash selection', () => {
  if (process.platform !== 'win32') return
  const environment = buildRuntimeContextParts(process.cwd()).find(part => part.name === 'Environment')
  assert.match(environment.content, /Shell: auto/)
  if (detectShell().gitBash) {
    assert.match(environment.content, /Git Bash/)
    assert.match(environment.content, /bash\.exe/)
  }
  const bash = TOOL_BY_NAME.get('Bash')
  assert.deepEqual(bash.input_schema.properties.shell.enum, ['auto', 'git-bash', 'cmd'])
})

await check('Git Bash runs ls/tail, cmd runs dir, and clean-PATH fallback still works', async () => {
  if (process.platform !== 'win32') return
  const ctx = { cwd: process.cwd() }
  if (detectShell().gitBash) {
    const listed = await executeTool('Bash', { command: 'ls -la .' }, ctx)
    assert.match(listed, /exit code: 0/)
    assert.match(listed, /src/)

    const tailed = await executeTool('Bash', { command: "printf 'one\\ntwo\\n' | tail -1" }, ctx)
    assert.match(tailed, /two/)
    assert.doesNotMatch(tailed, /one/)
    assert.match(tailed, /exit code: 0/)

    const mixed = await executeTool('Bash', { command: 'printf "one\\ntwo\\nthree\\n" 2>&1 | tail -2; echo after', shell: 'auto' }, ctx)
    assert.match(mixed, /exit code: 0/, String(mixed))
    assert.match(mixed, /two[\s\S]*three/)
    assert.match(mixed, /after/)
  }

  const dir = await executeTool('Bash', { command: 'dir .' }, ctx)
  assert.match(dir, /exit code: 0/)

  const previous = process.env.PATH
  process.env.PATH = 'C:\\Windows\\System32'
  try {
    const fallback = await executeTool('Bash', { command: 'ls -la .', shell: 'cmd' }, ctx)
    assert.match(fallback, /exit code: 0/)
    assert.doesNotMatch(fallback, /'ls' 不是内部或外部命令/)
    const tail = await executeTool('Bash', { command: 'echo one & echo two | tail -1', shell: 'cmd' }, ctx)
    assert.match(tail, /two/)
    assert.match(tail, /exit code: 0/)
  } finally {
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
  }

  const missing = await executeTool('Bash', { command: 'definitely-not-a-command' }, ctx)
  assert.doesNotMatch(missing, /exit code: 0/)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
