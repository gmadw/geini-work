// 「添加技能 / 添加 MCP」的落盘规则：面板只负责收集字段，校验与写盘都放在这里，
// 这样命令行、测试与别的宿主能复用同一套行为，不必各自拼路径。
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { copyFolder } from './folder-import.ts'
import { extractZip } from './plugin-zip.ts'
import { readSkillMeta } from './skills.ts'
import { SkillReviewBlocked, reviewSkillDir } from './skill-review.ts'
import { installDirectoryAtomic, recoverDirectorySwaps } from './directory-swap.ts'
import {
  extensionLockFileForRoot,
  hashDirectoryTree,
  lockDigestDifferences,
  lockMismatchError,
  readExtensionLock,
  recordExtensionLock,
  sha256File,
  verifyDirectoryAgainstLock,
} from './extension-lock.ts'

const SKILL_FILE = 'SKILL.md'
const MCP_NAME = /^[a-z0-9][a-z0-9-]*$/

function expandHome(value) {
  if (value === '~') return os.homedir()
  return value.replace(/^~(?=[\\/])/, os.homedir())
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function isFile(target) {
  try {
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}

// 目录名就是技能在列表里的键，不能带路径分隔符；中文名照常保留。
export function safeSkillName(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 64)
  if (!cleaned) throw new Error('技能名为空：请在 SKILL.md 的 frontmatter 里写 name，或用一个有名字的目录。')
  return cleaned
}

// 压缩包与仓库常多包一层同名目录：只有唯一候选时才自动下探，多候选就要求用户指明。
export async function findSkillRoot(dir) {
  if (await isFile(path.join(dir, SKILL_FILE))) return dir
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const child = path.join(dir, entry.name)
    if (await isFile(path.join(child, SKILL_FILE))) candidates.push(child)
  }
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) {
    const names = candidates.map(item => path.basename(item)).join('、')
    throw new Error(`来源里有多个技能目录（${names}），请把要安装的那个目录单独传进来。`)
  }
  throw new Error(`来源里没有 ${SKILL_FILE}：${dir}\n技能目录必须直接包含 ${SKILL_FILE}。`)
}

async function resolveSource(source, { cwd, unzip }) {
  const raw = String(source ?? '').trim()
  if (!raw) throw new Error('请填写技能来源：一个包含 SKILL.md 的目录，或一个 .zip 压缩包。')
  const abs = path.resolve(cwd, expandHome(raw))
  let info
  try {
    info = await stat(abs)
  } catch {
    throw new Error(`找不到技能来源：${raw}（解析为 ${abs}）`)
  }

  let stage = ''
  let dir = abs
  let archiveSha256 = ''
  if (info.isFile()) {
    if (!/\.zip$/i.test(abs)) throw new Error(`只支持目录或 .zip 压缩包：${abs}`)
    archiveSha256 = await sha256File(abs)
    stage = await mkdtemp(path.join(os.tmpdir(), 'geini-skill-'))
    try {
      await unzip(abs, stage)
      dir = await findSkillRoot(stage)
    } catch (error) {
      await rm(stage, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  } else if (info.isDirectory()) {
    dir = await findSkillRoot(abs)
  } else {
    throw new Error(`技能来源既不是目录也不是文件：${abs}`)
  }

  let treeHash = ''
  try {
    treeHash = await hashDirectoryTree(dir, { copyRules: true })
  } catch (error) {
    await (stage ? rm(stage, { recursive: true, force: true }) : Promise.resolve()).catch(() => {})
    throw error
  }
  return {
    dir,
    recordedSource: abs,
    resolved: { treeHash, ...(archiveSha256 ? { archiveSha256 } : {}) },
    cleanup: stage ? () => rm(stage, { recursive: true, force: true }).catch(() => {}) : async () => {},
  }
}

// 只审查不安装：面板点了「确定安装」先看这一份结论，再由人决定要不要跳过。
export async function reviewSkillSource(source, { cwd = process.cwd(), unzip = extractZip }: any = {}) {
  const resolved = await resolveSource(source, { cwd, unzip })
  try {
    return await reviewSkillDir(resolved.dir)
  } finally {
    await resolved.cleanup()
  }
}

export async function installSkill(source, {
  cwd = process.cwd(),
  target = 'user',
  root = '',
  overwrite = false,
  unzip = extractZip,
  userDir = geiniPath('skills'),
  skipReview = false,
  renameImpl = rename,
  lockOptions,
  frozen = false,
  lockFile = '',
}: any = {}) {
  const resolved = await resolveSource(source, { cwd, unzip })
  const sourceDir = resolved.dir
  const destRoot = path.resolve(root || (target === 'project' ? path.join(cwd, 'skills') : userDir))
  const lockPath = lockFile || extensionLockFileForRoot(destRoot)
  try {
    // 快照先审后写：风险技能不该在磁盘上留下副本，哪怕随后就会被覆盖。
    const review = skipReview
      ? { verdict: 'skipped', findings: [], scanned: { files: 0, bytes: 0 }, reviewedAt: new Date().toISOString() }
      : await reviewSkillDir(sourceDir)
    if (review.verdict === 'block') throw new SkillReviewBlocked(review)

    // 从技能目录里再装一次自己：copyFolder 会一边读一边写同一个目录。
    if (isInside(sourceDir, destRoot)) {
      throw new Error(`来源已经在目标技能目录里：${sourceDir}\n换个目录安装，或先把技能挪到别处。`)
    }

    const data: any = await readSkillMeta(path.join(sourceDir, SKILL_FILE)).catch(() => ({}))
    const name = safeSkillName(data.name || path.basename(sourceDir))
    const dest = path.join(destRoot, name)
    const existed = await exists(dest)
    if (existed && !overwrite) throw new Error(`同名技能已存在：${dest}\n勾选「覆盖同名」再添加，或先在列表里删掉旧的。`)

    const lock = await readExtensionLock(lockPath)
    const locked = lock.skills?.[name]
    const actual = { source: resolved.recordedSource, resolved: resolved.resolved }
    if (frozen && !locked) {
      throw new Error(
        `--frozen 校验失败：锁文件里没有技能 ${name} 的锁定条目。\n`
          + '请先不带 --frozen 安装一次以生成来源摘要，或检查锁文件位置是否正确。',
      )
    }
    if (frozen && existed) {
      const verified = await verifyDirectoryAgainstLock('skills', name, dest, locked)
      if (!verified.ok) throw new Error(verified.error)
    }
    let warning = ''
    if (locked) {
      const diffs = lockDigestDifferences(locked, actual)
      if (diffs.length > 0) {
        if (frozen) throw lockMismatchError('skills', name, locked, actual, diffs)
        warning = `技能 ${name} 的来源摘要与锁文件不一致（已更新锁文件；CI 可加 --frozen 强制校验）：\n- ${diffs.join('\n- ')}`
      } else if (existed) {
        const verified = await verifyDirectoryAgainstLock('skills', name, dest, locked)
        if (!verified.ok) {
          if (frozen) throw new Error(verified.error)
          warning = `已安装技能 ${name} 的目录与锁文件摘要不一致（本次安装将覆盖它）：\n- 目录树哈希 期望 ${verified.expected}，实际 ${verified.actual}`
        }
      }
    }

    // 三段改名原子覆盖（dest → .prev、incoming → dest、失败回滚）+ 跨进程目标锁内复查 overwrite，
    // 绝不先 rm(dest)：进程在任一步骤崩溃，旧技能目录要么原位未动、要么完整留在 .prev 可被恢复。
    await mkdir(destRoot, { recursive: true })
    await recoverDirectorySwaps(destRoot, { lockOptions }).catch(() => {
      // 其它目标上的残留备份清理失败不影响本次安装；本目标的 .prev 会在拿本目标锁后再次恢复。
    })
    await installDirectoryAtomic({
      sourceDir,
      dest,
      overwrite,
      overwriteError: new Error(`同名技能已存在：${dest}\n勾选「覆盖同名」再添加，或先在列表里删掉旧的。`),
      copyImpl: copyFolder,
      renameImpl,
      lockOptions,
    })
    const installedAt = new Date().toISOString()
    const installedTree = await hashDirectoryTree(dest)
    await recordExtensionLock('skills', name, {
      source: resolved.recordedSource,
      target: target === 'project' ? 'project' : 'user',
      resolved: { ...resolved.resolved, treeHash: installedTree },
      installedAt,
      dir: dest,
    }, { file: lockPath })

    return {
      name,
      dir: dest,
      description: String(data.description ?? '').replace(/\s+/g, ' ').trim(),
      target: target === 'project' ? 'project' : 'user',
      review,
      resolved: { ...resolved.resolved, treeHash: installedTree },
      ...(warning ? { warning } : {}),
    }
  } finally {
    await resolved.cleanup()
  }
}

// 校验已安装技能与锁文件：CI 可跑 geini skill verify 或安装时加 --frozen。
export async function verifySkills({ root = '', target = 'user', cwd = process.cwd(), userDir = geiniPath('skills'), lockFile = '', name = '' }: any = {}) {
  const destRoot = path.resolve(root || (target === 'project' ? path.join(cwd, 'skills') : userDir))
  const file = lockFile || extensionLockFileForRoot(destRoot)
  const lock = await readExtensionLock(file)
  const installed = (await readdir(destRoot, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => entry.name)
  const names = name
    ? [name]
    : [...new Set([...Object.keys(lock.skills ?? {}), ...installed])].sort()
  const results = []
  for (const itemName of names) {
    const dir = path.join(destRoot, itemName)
    const locked = lock.skills?.[itemName]
    if (!(await exists(dir))) {
      results.push({ name: itemName, ok: false, error: locked ? `技能 ${itemName} 已锁定但目录不存在：${dir}` : `技能 ${itemName} 未安装` })
      continue
    }
    if (!locked) {
      results.push({ name: itemName, ok: false, error: `技能 ${itemName} 没有锁条目（无法校验来源摘要）；请重新安装一次生成锁记录` })
      continue
    }
    const verified = await verifyDirectoryAgainstLock('skills', itemName, dir, locked)
    if (!verified.ok) results.push({ name: itemName, ok: false, expected: verified.expected, actual: verified.actual, error: verified.error })
    else results.push({ name: itemName, ok: true, expected: verified.expected, actual: verified.actual })
  }
  return { ok: results.length > 0 && results.every(item => item.ok), results, lockFile: file }
}

function toLines(value) {
  return String(value ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

// 表单里用「一行一对」比 JSON 好填；写进配置前统一收敛成对象。
function parsePairs(value, separator, label) {
  const out = {}
  for (const line of toLines(value)) {
    const at = line.indexOf(separator)
    if (at <= 0) {
      throw new Error(`${label}每行写一条「键${separator}值」：「${line}」缺分隔符。`)
    }
    const key = line.slice(0, at).trim()
    const val = line.slice(at + 1).trim()
    if (!key) throw new Error(`${label}每行写一条「键${separator}值」：「${line}」缺键名。`)
    out[key] = val
  }
  return out
}

export function normalizeMcpConfig(input: any = {}) {
  if (input.transport === 'http') {
    const url = String(input.url ?? '').trim()
    let parsed = null
    try {
      parsed = new URL(url)
    } catch {
      parsed = null
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol)) {
      throw new Error('远程 MCP 需要一个 http:// 或 https:// 地址。')
    }
    const headers = parsePairs(input.headers, ':', '请求头')
    const config: any = { type: 'http', url }
    if (Object.keys(headers).length) config.headers = headers
    if (input.trustReadOnlyHint === true) config.trustReadOnlyHint = true
    return config
  }

  const command = String(input.command ?? '').trim()
  if (!command) throw new Error('本地 MCP 要填写启动命令，例如 npx。')
  const args = toLines(input.args)
  const env = parsePairs(input.env, '=', '环境变量')
  const config: any = { command }
  if (args.length) config.args = args
  if (Object.keys(env).length) config.env = env
  if (input.trustReadOnlyHint === true) config.trustReadOnlyHint = true
  return config
}

async function readMcpDocument(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  if (!raw.trim()) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`mcp.json 不是合法 JSON：${file}（${error.message}）`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`mcp.json 顶层必须是对象：${file}`)
  }
  const servers = parsed.mcpServers
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) {
    throw new Error(`mcp.json 的 mcpServers 必须是对象：${file}`)
  }
  return parsed
}

export async function addMcpServer({ name, config, file = geiniPath('mcp.json'), overwrite = false }: any = {}) {
  const key = String(name ?? '').trim()
  if (!MCP_NAME.test(key)) {
    throw new Error(`MCP 名称只能用半角小写字母、数字和连字符，并以字母或数字开头：「${key || '空'}」`)
  }
  const normalized = normalizeMcpConfig(config ?? {})
  const doc = await readMcpDocument(file)
  const servers = doc.mcpServers ?? {}
  if (servers[key] !== undefined && !overwrite) {
    throw new Error(`${file} 里已经有服务器 ${key}：勾选「覆盖同名」再添加，或换一个名称。`)
  }

  const next = { ...doc, mcpServers: { ...servers, [key]: normalized } }
  await writeMcpDocument(file, next)
  return { name: key, config: normalized, file }
}

async function writeMcpDocument(file, next) {
  const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

// 只改 trustReadOnlyHint 开关：层叠合并按整条替换，所以不能往 mcp.json 写只有这一个字段的条目。
// 若服务器原本来自插件/全局预设（用户 mcp.json 里还没有它），先把当前完整启动配置固化下来再写开关。
export async function setMcpServerTrust({ name, trustReadOnlyHint, file = geiniPath('mcp.json'), fallbackConfig = null }: any = {}) {
  const key = String(name ?? '').trim()
  if (!MCP_NAME.test(key)) throw new Error(`MCP 名称不合法：「${key || '空'}」`)
  if (typeof trustReadOnlyHint !== 'boolean') throw new Error('trustReadOnlyHint 必须是布尔值 true 或 false。')
  const doc = await readMcpDocument(file)
  const servers = doc.mcpServers ?? {}
  const existing = servers[key]
  const baseSource = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : fallbackConfig
  if (!baseSource || typeof baseSource !== 'object' || (!baseSource.command && !baseSource.url)) {
    throw new Error(`找不到服务器 ${key} 的启动配置（不在 ${file} 中，当前目录也没有可固化的配置）。`)
  }
  const config: any = { ...baseSource }
  // builtin 只能由目录自动发现赋予；落进用户清单后不再自带内置身份，避免越级变成默认可信。
  delete config.builtin
  delete config.trustReadOnlyHint
  if (trustReadOnlyHint) config.trustReadOnlyHint = true
  const next = { ...doc, mcpServers: { ...servers, [key]: config } }
  await writeMcpDocument(file, next)
  return { name: key, config, file }
}
