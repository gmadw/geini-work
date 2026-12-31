import { execFile } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_DIR, CONFIG_FILE, geiniPath } from './config.ts'
import { readJsonText } from './text-file.ts'
import { loadSkills } from './skills.ts'
import { topEntries, usageFacts } from './user-profile-usage.ts'
import { collectRecentActivity } from './user-profile-recent.ts'
import { readWorkspace } from './workspace-state.ts'

// 只采集“能测到的东西”：宿主、可执行工具、配置、工作区、会话记录。

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.backup', 'dist', 'build', '.next', '__pycache__',
  '.venv', 'venv', '.geini', '.worktrees', '.fast', '.impeccable', '.cache',
])

const TOOL_PROBES = [
  ['node', ['--version']],
  ['npm', ['--version']],
  ['pnpm', ['--version']],
  ['yarn', ['--version']],
  ['bun', ['--version']],
  ['deno', ['--version']],
  ['git', ['--version']],
  ['python', ['--version']],
  ['python3', ['--version']],
  ['pip', ['--version']],
  ['uv', ['--version']],
  ['rg', ['--version']],
  ['docker', ['--version']],
  ['code', ['--version']],
  ['pwsh', ['--version']],
  ['go', ['version']],
  ['cargo', ['--version']],
  ['java', ['-version']],
  ['ffmpeg', ['-version']],
  ['magick', ['-version']],
  ['curl', ['--version']],
]

function runCapture(command, args, timeout = 5000) {
  return new Promise<string>(resolve => {
    // 探测失败本身就是结论（工具没装），不抛错。
    // Windows 上 npm / code 之类是 .cmd 垫片，必须过 cmd.exe 才能执行。
    const options = {
      timeout,
      windowsHide: true,
      maxBuffer: 256 * 1024,
      shell: process.platform === 'win32',
    }
    execFile(command, args, options, (error, stdout, stderr) => {
      resolve(`${stdout || ''}\n${stderr || ''}`.trim())
    })
  })
}

const NOT_A_VERSION = /(not recognized|不是内部或外部命令|command not found|No such file|was not found|无法将|找不到)/i

function versionLine(text) {
  const line = String(text).split(/\r?\n/).map(item => item.trim()).filter(Boolean)[0] ?? ''
  if (!line || NOT_A_VERSION.test(line) || !/\d+\.\d+/.test(line)) return ''
  return line.replace(/\s+/g, ' ').slice(0, 100)
}

async function readJson(file) {
  try {
    return JSON.parse(await readJsonText(file))
  } catch {
    return null
  }
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

function hostFacts() {
  const locale = Intl.DateTimeFormat().resolvedOptions()
  const shell = process.platform === 'win32'
    ? 'PowerShell'
    : path.basename(process.env.SHELL || '') || 'sh'
  const terminal = process.env.WT_SESSION
    ? 'Windows Terminal'
    : process.env.TERM_PROGRAM || process.env.TERM || ''
  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    label: typeof os.version === 'function' ? os.version() : '',
    cpus: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 1024 ** 3),
    shell,
    terminal,
    node: process.version,
    locale: locale.locale,
    timezone: locale.timeZone,
    home: os.homedir(),
  }
}

export async function probeToolchain() {
  const results = await Promise.all(
    TOOL_PROBES.map(async ([name, args]) => {
      const line = versionLine(await runCapture(name, args))
      return line ? { name, version: line } : null
    }),
  )
  const found = results.filter(Boolean)
  const missing = TOOL_PROBES.map(([name]) => name).filter(name => !found.some(item => item.name === name))
  return { found, missing }
}

async function probeWsl() {
  if (process.platform !== 'win32') return []
  const text = await runCapture('wsl.exe', ['-l', '-q'], 6000)
  if (!text || NOT_A_VERSION.test(text)) return []
  // wsl.exe 用 UTF-16 输出；没装 WSL 时这里是本地化的帮助文本，只认像发行版名的行。
  return text
    .split(/\r?\n/)
    .map(line => line.replace(/\0/g, '').trim())
    .filter(line => /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(line))
    .slice(0, 5)
}

async function countExtensions(dir, { maxDepth = 2, maxEntries = 600 }: any = {}) {
  const counts = new Map()
  let seen = 0
  const walk = async (current, depth) => {
    if (depth > maxDepth || seen >= maxEntries) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (seen >= maxEntries) return
      if (entry.name.startsWith('.')) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full, depth + 1)
        continue
      }
      seen++
      const ext = path.extname(entry.name).toLowerCase()
      if (ext) counts.set(ext, (counts.get(ext) ?? 0) + 1)
    }
  }
  await walk(dir, 0)
  return counts
}

async function workspaceFacts(dir) {
  const facts = { path: dir, sessions: 0, manifest: [], exts: [] }
  const pkg = await readJson(path.join(dir, 'package.json'))
  if (pkg && typeof pkg === 'object') {
    facts.manifest.push(`package.json ${pkg.name ?? '(no name)'}${pkg.type ? ` · ${pkg.type}` : ''}`)
    const scripts = Object.keys(pkg.scripts ?? {})
    if (scripts.length) facts.manifest.push(`scripts: ${scripts.slice(0, 6).join(', ')}`)
  }
  for (const name of ['pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'AGENTS.md']) {
    if (await exists(path.join(dir, name))) facts.manifest.push(name)
  }
  facts.exts = topEntries(await countExtensions(dir), 4)
  return facts
}

async function listSessionFiles(dir) {
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.jsonl'))
  } catch {
    return []
  }
  const files = await Promise.all(
    names.map(async name => {
      const file = path.join(dir, name)
      try {
        const info = await stat(file)
        return { file, mtime: info.mtime.getTime(), size: info.size }
      } catch {
        return null
      }
    }),
  )
  return files.filter(Boolean)
}

async function projectFacts({ maxWorkspaces = 6 }: any = {}) {
  const empty = { totalSessions: 0, workspaces: [], projects: [] }
  const root = path.join(CONFIG_DIR, 'projects')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return empty
  }
  const projects = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const workspace = (await readWorkspace(dir)) ?? ''
    const files = await listSessionFiles(path.join(dir, 'sessions'))
    projects.push({ dir, workspace, files, newest: files.reduce((max, file) => Math.max(max, file.mtime), 0) })
  }
  const withSessions = projects.filter(project => project.files.length > 0)
  const picked = withSessions.sort((a, b) => b.newest - a.newest).slice(0, maxWorkspaces)
  const workspaces = []
  for (const project of picked) {
    if (!project.workspace || !(await exists(project.workspace))) continue
    const facts = await workspaceFacts(project.workspace)
    facts.sessions = project.files.length
    workspaces.push(facts)
  }
  return {
    totalSessions: projects.reduce((total, project) => total + project.files.length, 0),
    workspaces,
    projects,
  }
}

async function geiniFacts(cwd, runtime) {
  // 只挑展示字段：apiKey 之类的凭据永远不进档案。
  const config = await readJson(CONFIG_FILE)
  const servers = Object.keys((await readJson(geiniPath('mcp.json')))?.mcpServers ?? {})
  const hooks = Object.keys((await readJson(geiniPath('hooks.json'))) ?? {})
  let plugins = []
  try {
    plugins = (await readdir(geiniPath('plugins'), { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
  } catch {
    plugins = []
  }
  let skills = []
  if (runtime?.skills instanceof Map) {
    skills = [...runtime.skills.keys()]
  } else {
    try {
      skills = [...(await loadSkills({ cwd })).keys()]
    } catch {
      skills = []
    }
  }
  let endpoint = ''
  try {
    endpoint = new URL(config?.baseUrl ?? '').host
  } catch {
    endpoint = ''
  }
  return {
    provider: config?.provider ?? 'default',
    model: config?.model ?? 'default',
    endpoint,
    permissionMode: config?.permissionMode ?? 'default',
    thinking: [config?.thinkingMode, config?.reasoningEffort].filter(Boolean).join(' / '),
    tui: config?.tui !== false,
    servers,
    hooks,
    plugins,
    skills,
  }
}

export async function collectProfileFacts({ cwd = process.cwd(), runtime = null, probe = true }: any = {}) {
  const host = hostFacts()
  const [toolchain, wsl] = probe
    ? await Promise.all([probeToolchain(), probeWsl()])
    : [{ found: [], missing: TOOL_PROBES.map(([name]) => name) }, []]
  const projects = await projectFacts()
  return {
    generatedAt: new Date().toISOString(),
    host,
    toolchain,
    wsl,
    workspaces: projects.workspaces,
    totalSessions: projects.totalSessions,
    geini: await geiniFacts(cwd, runtime),
    usage: await usageFacts(projects.projects),
    recent: await collectRecentActivity({ cwd }),
    probed: probe,
  }
}
