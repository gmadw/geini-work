// 扩展/技能安装的来源与完整性锁：记录来源、commit SHA / 归档 SHA-256、目录内容树哈希，
// 并在 --frozen 模式下校验来源与已安装目录；任何摘要差异都给出可核对的期望/实际值。
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, readlink, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { FOLDER_SKIP } from './folder-import.ts'

const SKIP = new Set(FOLDER_SKIP)
const LOCK_VERSION = 1

// 锁文件与目标根目录放在同一级（默认 ~/.geini/plugins → ~/.geini/extensions-lock.json），
// 测试或自定义 root 时天然隔离，不会污染真实用户目录。
export function extensionLockFileForRoot(root) {
  return path.join(path.dirname(path.resolve(root)), 'extensions-lock.json')
}

export async function sha256File(file) {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest('hex')
}

// 目录内容树哈希：覆盖所有会随安装复制的文件/目录（FOLDER_SKIP 与软链接按 copyFolder 规则跳过），
// 严格模式（默认）额外记录软链接与目录项，用于发现已安装目录里的篡改/夹带。
export async function hashDirectoryTree(root, { copyRules = false, excludeTop = [] } = {}) {
  const excluded = new Set(excludeTop)
  const records = []
  async function walk(dir, rel) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      throw new Error(`无法读取目录做完整性哈希：${dir}（${error.message}）`)
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue
      if (rel === '' && excluded.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      const info = await lstat(full)
      if (info.isSymbolicLink()) {
        if (copyRules) continue
        let target = ''
        try {
          target = await readlink(full)
        } catch {
          target = '(unreadable)'
        }
        records.push(`L ${relPath} ${target}`)
        continue
      }
      if (info.isDirectory()) {
        records.push(`D ${relPath}`)
        await walk(full, relPath)
        continue
      }
      if (!info.isFile()) continue
      records.push(`F ${relPath} ${info.size} ${await sha256File(full)}`)
    }
  }
  const info = await lstat(root).catch(() => null)
  if (!info) throw new Error(`完整性根目录不存在：${root}`)
  if (!info.isDirectory()) throw new Error(`完整性根路径不是目录：${root}`)
  await walk(root, '')
  records.sort()
  const digest = createHash('sha256').update(records.join('\n')).digest('hex')
  return `sha256:${digest}`
}

function normalizeLockDoc(raw) {
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    ...doc,
    version: LOCK_VERSION,
    plugins: doc.plugins && typeof doc.plugins === 'object' && !Array.isArray(doc.plugins) ? doc.plugins : {},
    skills: doc.skills && typeof doc.skills === 'object' && !Array.isArray(doc.skills) ? doc.skills : {},
  }
}

export async function readExtensionLock(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return normalizeLockDoc({})
    throw new Error(`无法读取扩展锁文件：${file}（${error.message}）`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`扩展锁文件不是合法 JSON：${file}（${error.message}）`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`扩展锁文件顶层必须是对象：${file}`)
  }
  return normalizeLockDoc(parsed)
}

export async function writeExtensionLock(file, doc) {
  const next = normalizeLockDoc(doc)
  next.version = LOCK_VERSION
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  await rename(temp, file)
  return next
}

export async function recordExtensionLock(kind, name, entry, { file, lock }: any = {}) {
  const doc = lock ?? await readExtensionLock(file)
  const bucket = kind === 'plugins' ? 'plugins' : 'skills'
  doc[bucket] = doc[bucket] && typeof doc[bucket] === 'object' ? doc[bucket] : {}
  doc[bucket][name] = entry
  await writeExtensionLock(file, doc)
  return entry
}

export async function removeExtensionLock(kind, name, { file }: any = {}) {
  if (!file) return false
  let doc
  try {
    doc = await readExtensionLock(file)
  } catch {
    return false
  }
  const bucket = kind === 'plugins' ? 'plugins' : 'skills'
  if (!doc[bucket]?.[name]) return false
  delete doc[bucket][name]
  await writeExtensionLock(file, doc)
  return true
}

export function resolvedDigestSummary(entry) {
  const resolved = entry?.resolved ?? {}
  const parts = []
  if (resolved.treeHash) parts.push(`tree=${resolved.treeHash}`)
  if (resolved.archiveSha256) parts.push(`archive=${resolved.archiveSha256}`)
  if (resolved.commit) parts.push(`commit=${resolved.commit}`)
  if (entry?.source) parts.push(`source=${entry.source}`)
  return parts.join(' ')
}

// 比较锁定摘要与当前来源：目录树哈希是核心，归档/commit 摘要有记录时也必须一致。
export function lockDigestDifferences(expected, actual) {
  const diffs = []
  const exp = expected?.resolved ?? {}
  const act = actual?.resolved ?? {}
  if (!exp.treeHash || exp.treeHash !== act.treeHash) {
    diffs.push(`目录树哈希 期望 ${exp.treeHash ?? '(锁文件中缺失)'}，实际 ${act.treeHash ?? '(缺失)'}`)
  }
  if (exp.archiveSha256 && exp.archiveSha256 !== act.archiveSha256) {
    diffs.push(`归档 SHA-256 期望 ${exp.archiveSha256}，实际 ${act.archiveSha256 ?? '(无)'}`)
  }
  if (exp.commit && exp.commit !== act.commit) {
    diffs.push(`commit SHA 期望 ${exp.commit}，实际 ${act.commit ?? '(无)'}`)
  }
  if (expected?.source && actual?.source && expected.source !== actual.source) {
    diffs.push(`来源 期望 ${expected.source}，实际 ${actual.source}`)
  }
  return diffs
}

export function lockMismatchError(kind, name, expected, actual, diffs) {
  const label = kind === 'plugins' ? '插件' : '技能'
  return new Error(
    `--frozen 校验失败：${label} ${name} 的来源摘要与锁文件不一致。\n`
      + diffs.map(line => `- ${line}`).join('\n')
      + `\n锁定条目：${resolvedDigestSummary(expected) || '(空)'}`
      + `\n当前来源：${resolvedDigestSummary(actual) || '(空)'}`,
  )
}

export async function verifyDirectoryAgainstLock(kind, name, dir, entry, { copyRules = false } = {}) {
  const actualTree = await hashDirectoryTree(dir, { copyRules, excludeTop: kind === 'plugins' ? ['.geini-plugin.json'] : [] })
  const expectedTree = entry?.resolved?.treeHash
  if (expectedTree && actualTree !== expectedTree) {
    return {
      ok: false,
      expected: expectedTree,
      actual: actualTree,
      error: `--frozen 校验失败：${kind === 'plugins' ? '插件' : '技能'} ${name} 的已安装目录被改动。\n`
        + `- 目录树哈希 期望 ${expectedTree}，实际 ${actualTree}`,
    }
  }
  return { ok: true, expected: expectedTree ?? '', actual: actualTree }
}
