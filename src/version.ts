// 版本号适配层：把 package.json 的 version 作为唯一事实来源，向外提供读取、
// 一致性检查、递增（含 CHANGELOG 更新）与发布打 tag 能力。

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CHANGELOG_HEADER,
  bumpVersion,
  compareVersions,
  formatDate,
  formatVersionLine,
  hasChangelogEntry,
  isValidVersion,
  latestChangelogVersion,
  lockfileRootVersions,
  releaseChangelog,
  syncLockfileVersion,
} from '../core/version.ts'

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const FALLBACK_NAME = 'geini work'

export function parsePackageFile(file, injectedVersion = process.env.GEINI_BUILD_VERSION ?? '') {
  const injected = String(injectedVersion ?? '').trim()
  // Bun --compile 会把包内 package.json 重写成 B:\~BUN\package.json 且把 3.5.3 截成非 SemVer 的 "3.5"：只认严格 SemVer。
  const semver = value => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const ownVersion = typeof parsed.version === 'string' ? parsed.version.trim() : ''
    return {
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : FALLBACK_NAME,
      version: semver(ownVersion) ? ownVersion : injected,
      pkg: parsed,
    }
  } catch {
    // 打包产物里 package.json 可能不在磁盘上：退回构建时注入的版本号，或留空。
    return { name: FALLBACK_NAME, version: injected, pkg: null }
  }
}

const initial = parsePackageFile(path.join(PROJECT_ROOT, 'package.json'))

export const APP_INFO = Object.freeze({ name: initial.name, version: initial.version })
export const APP_NAME = APP_INFO.name
export const APP_VERSION = APP_INFO.version

export function getAppInfo() {
  return {
    name: APP_NAME,
    version: APP_VERSION,
    node: process.version,
    package: path.join(PROJECT_ROOT, 'package.json'),
  }
}

export function getAppVersion() {
  return APP_VERSION
}

export function versionLine() {
  return formatVersionLine(APP_INFO)
}

export function changelogFile(root = PROJECT_ROOT) {
  return path.join(root, 'CHANGELOG.md')
}

// 一致性检查：package.json 合法 + CHANGELOG 最新条目与它一致。
// 只读，不修改任何文件；CLI 的 `geini version check` 与发布脚本共用。
export function checkVersionConsistency({ root = PROJECT_ROOT }: any = {}) {
  const packageFile = path.join(root, 'package.json')
  const logFile = changelogFile(root)
  const checks = []
  let version = ''
  let name = FALLBACK_NAME

  try {
    const parsed = JSON.parse(readFileSync(packageFile, 'utf8'))
    name = parsed.name || FALLBACK_NAME
    version = String(parsed.version ?? '').trim()
    if (!isValidVersion(version)) throw new Error(`版本号 "${version}" 不是合法的 SemVer`)
    checks.push({ name: 'package.json', ok: true, detail: `${name}@${version}` })
  } catch (error) {
    checks.push({ name: 'package.json', ok: false, detail: error.message })
  }

  let changelogText = ''
  try {
    changelogText = readFileSync(logFile, 'utf8')
  } catch (error) {
    checks.push({ name: 'CHANGELOG.md', ok: false, detail: `无法读取：${error.message}` })
  }

  if (changelogText) {
    const latest = latestChangelogVersion(changelogText)
    if (!latest) {
      checks.push({ name: 'CHANGELOG.md', ok: false, detail: '找不到任何 ## [x.y.z] 版本条目' })
    } else if (version && latest !== version) {
      checks.push({ name: 'CHANGELOG.md', ok: false, detail: `最新条目 ${latest} 与 package.json ${version} 不一致` })
    } else {
      checks.push({ name: 'CHANGELOG.md', ok: true, detail: `最新条目 ${latest}` })
    }
    if (version && !hasChangelogEntry(changelogText, version)) {
      checks.push({ name: 'CHANGELOG.md#current', ok: false, detail: `缺少 ${version} 的条目` })
    }
  }

  // package-lock.json 存在时，根包版本也必须跟随 package.json；不存在则跳过（裁剪仓库/临时目录）。
  const lockFile = path.join(root, LOCKFILE)
  if (existsSync(lockFile)) {
    try {
      const lockVersions = lockfileRootVersions(readFileSync(lockFile, 'utf8'))
      if (lockVersions.length === 0) {
        checks.push({ name: LOCKFILE, ok: true, detail: '未声明根包版本' })
      } else if (version && lockVersions.some(item => item !== version)) {
        checks.push({
          name: LOCKFILE,
          ok: false,
          detail: `根包版本 ${lockVersions.join('/')} 与 package.json ${version} 不一致`,
        })
      } else {
        checks.push({ name: LOCKFILE, ok: true, detail: `根包版本 ${lockVersions.join('/')}` })
      }
    } catch (error) {
      checks.push({ name: LOCKFILE, ok: false, detail: `无法解析：${error.message}` })
    }
  }

  return {
    ok: checks.every(check => check.ok),
    name,
    version,
    checks,
  }
}

export const RELEASE_FILES = ['package.json', 'CHANGELOG.md']
export const LOCKFILE = 'package-lock.json'

// 发布时要提交的文件：package-lock.json 存在才纳入，避免在无锁文件的仓库里 git add 报错。
export function releaseFiles(root = PROJECT_ROOT) {
  return existsSync(path.join(root, LOCKFILE)) ? [...RELEASE_FILES, LOCKFILE] : [...RELEASE_FILES]
}

function runGitRaw(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function runGit(root, args) {
  return runGitRaw(root, args).trim()
}

function assertGitRepo(root, tag) {
  let inside = false
  try {
    inside = runGit(root, ['rev-parse', '--is-inside-work-tree']) === 'true'
  } catch {
    // 非 git 仓库或没装 git：下面统一给出可读错误。
  }
  if (!inside) throw new Error(`目录 ${root} 不在 git 仓库内，无法打标签 ${tag}`)
}

function assertTagAvailable(root, tag) {
  if (runGit(root, ['tag', '-l', tag])) throw new Error(`标签 ${tag} 已存在`)
}

// 工作树里除 allowed 之外还有改动时拒绝打标签：否则标签会指向一个只含版本号、
// 缺少本次功能代码的提交。路径按 git 输出的正斜杠形式比较。
function assertCleanWorktree(root, { allowed = [], tag = '' }: any = {}) {
  const allowedSet = new Set(allowed.map(file => file.split('\\').join('/')))
  const dirty = []
  // 不能用 trim 后的输出：首行的状态列以空格开头，裁掉会把路径第一个字符切坏。
  for (const line of runGitRaw(root, ['status', '--porcelain']).split(/\r?\n/)) {
    if (!line.trim()) continue
    let file = line.slice(3).trim()
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1)
    if (file.includes(' -> ')) file = file.split(' -> ').pop().split('\\').join('/')
    if (!allowedSet.has(file)) dirty.push(file)
  }
  if (dirty.length === 0) return
  const sample = dirty.slice(0, 5).join('、') + (dirty.length > 5 ? ` 等 ${dirty.length} 个` : '')
  throw new Error(
    `工作区还有未提交的改动：${sample}。${tag ? `请先提交这些改动，再用 --tag 发布 ${tag}` : '请先提交后再发布'}`,
  )
}

// bump 之前调用：此时版本文件还没改，要求工作树完全干净，避免“版本号写了一半才发现不能打标签”。
export function preflightReleaseTag({ root = PROJECT_ROOT, version, files = RELEASE_FILES }: any = {}) {
  if (!isValidVersion(version)) throw new Error(`无法为无效版本 "${version}" 打标签`)
  const tag = `v${version}`
  assertGitRepo(root, tag)
  assertTagAvailable(root, tag)
  assertCleanWorktree(root, { allowed: [], tag })
  return { ok: true, tag, files }
}

// 递增版本号：同时改 package.json 与 CHANGELOG.md。dryRun 只计算不落盘。
// tag=true 时先做发布预检（git 仓库、标签不存在、工作树干净），再写文件并提交打标签。
export function bumpProjectVersion({
  root = PROJECT_ROOT,
  release = null,
  set = null,
  prereleaseId = '',
  notes = '',
  date = formatDate(),
  dryRun = false,
  tag = false,
}: any = {}) {
  const packageFile = path.join(root, 'package.json')
  const logFile = changelogFile(root)
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8'))
  const current = String(pkg.version ?? '').trim()
  if (!isValidVersion(current)) throw new Error(`package.json 的 version "${current}" 不是合法的 SemVer，请先修正`)

  let next
  if (set) {
    next = String(set).trim()
    if (!isValidVersion(next)) throw new Error(`无效的目标版本号 "${next}"：需要 SemVer 格式，例如 0.2.0`)
    if (compareVersions(next, current) <= 0) {
      throw new Error(`目标版本 ${next} 必须高于当前版本 ${current}`)
    }
  } else if (release) {
    next = bumpVersion(current, release, { prereleaseId })
  } else {
    throw new Error('缺少版本类型：请传 patch | minor | major | prerelease 或 --set <x.y.z>')
  }

  if (tag && !dryRun) preflightReleaseTag({ root, version: next })

  const changelogBefore = existsSync(logFile) ? readFileSync(logFile, 'utf8') : CHANGELOG_HEADER
  const changelogAfter = releaseChangelog(changelogBefore, { version: next, date, notes })
  const packageAfter = `${JSON.stringify({ ...pkg, version: next }, null, 2)}\n`
  const lockFile = path.join(root, LOCKFILE)
  const lockBefore = existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : null
  // 先算完再写盘：锁文件解析失败会在这里抛错，不会留下只改了一半的发布文件。
  const lockAfter = lockBefore === null ? null : syncLockfileVersion(lockBefore, next)

  if (!dryRun) {
    writeFileSync(packageFile, packageAfter, 'utf8')
    writeFileSync(logFile, changelogAfter, 'utf8')
    if (lockAfter !== null && lockAfter !== lockBefore) writeFileSync(lockFile, lockAfter, 'utf8')
  }

  const tagResult = tag ? createReleaseTag({ root, version: next, files: releaseFiles(root), dryRun }) : null

  return {
    ok: true,
    from: current,
    to: next,
    release,
    dryRun,
    packageFile,
    changelogFile: logFile,
    lockFile: lockAfter === null ? null : lockFile,
    packageAfter,
    changelogAfter,
    lockAfter,
    tag: tagResult,
  }
}

// 发布留痕：提交 package.json 与 CHANGELOG.md，并打附注标签 v<version>。
export function createReleaseTag({
  root = PROJECT_ROOT,
  version,
  files = RELEASE_FILES,
  message = '',
  dryRun = false,
}: any = {}) {
  if (!isValidVersion(version)) throw new Error(`无法为无效版本 "${version}" 打标签`)
  const tag = `v${version}`
  const commitMessage = message || `chore(release): ${tag}`
  assertGitRepo(root, tag)
  assertTagAvailable(root, tag)
  if (!dryRun) assertCleanWorktree(root, { allowed: files, tag })

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      tag,
      command: `git add ${files.join(' ')} && git commit -m "${commitMessage}" -- ${files.join(' ')} && git tag -a ${tag} -m "${tag}"`,
    }
  }

  runGit(root, ['add', '--', ...files])
  runGit(root, ['commit', '-m', commitMessage, '--', ...files])
  runGit(root, ['tag', '-a', tag, '-m', tag])
  return { ok: true, dryRun: false, tag, commit: commitMessage }
}
