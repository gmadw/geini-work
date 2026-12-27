// 版本号内核：SemVer 解析 / 比较 / 递增，以及 CHANGELOG 的纯文本维护。
// 平台无关：不引用 node: 内置模块，不碰文件系统；读文件与写文件在 src/version.js。

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

export const RELEASE_TYPES = ['patch', 'minor', 'major', 'prerelease', 'prepatch', 'preminor', 'premajor']

export const CHANGELOG_HEADER = `# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（\`MAJOR.MINOR.PATCH\`）和 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法。
版本号的唯一事实来源是 \`package.json\` 的 \`version\` 字段，其余位置都从它派生。
`

function invalid(input, reason = '需要 SemVer 格式 MAJOR.MINOR.PATCH[-prerelease][+build]') {
  return new Error(`无效的版本号 "${input}"：${reason}（例如 0.1.0、1.2.3-beta.1）`)
}

export function parseVersion(input) {
  const text = String(input ?? '').trim()
  const match = SEMVER_RE.exec(text)
  if (!match) throw invalid(text)
  const [, major, minor, patch, prerelease, build] = match
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split('.') : [],
    build: build ? build.split('.') : [],
  }
}

export function isValidVersion(input) {
  try {
    parseVersion(input)
    return true
  } catch {
    // 非法版本号是正常的校验结果，不是异常。
    return false
  }
}

export function formatVersion(parsed) {
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  const pre = parsed.prerelease?.length ? `-${parsed.prerelease.join('.')}` : ''
  const build = parsed.build?.length ? `+${parsed.build.join('.')}` : ''
  return `${base}${pre}${build}`
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a)
  const bNum = /^\d+$/.test(b)
  if (aNum && bNum) return Number(a) === Number(b) ? 0 : Number(a) < Number(b) ? -1 : 1
  if (aNum) return -1
  if (bNum) return 1
  return a === b ? 0 : a < b ? -1 : 1
}

// 按 SemVer 11 的优先级比较：忽略 build 元数据；无 prerelease 的版本高于同基线的预发布版本。
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  const apre = a.prerelease
  const bpre = b.prerelease
  if (!apre.length && !bpre.length) return 0
  if (!apre.length) return 1
  if (!bpre.length) return -1
  const len = Math.max(apre.length, bpre.length)
  for (let i = 0; i < len; i++) {
    if (apre[i] === undefined) return -1
    if (bpre[i] === undefined) return 1
    const order = compareIdentifiers(apre[i], bpre[i])
    if (order !== 0) return order
  }
  return 0
}

function startPrerelease(prereleaseId) {
  return prereleaseId ? [prereleaseId, '0'] : ['0']
}

function bumpPrerelease(parsed, prereleaseId) {
  if (!parsed.prerelease.length) return { parsed, prerelease: startPrerelease(prereleaseId) }
  const current = [...parsed.prerelease]
  if (prereleaseId && current[0] !== prereleaseId) return { parsed, prerelease: startPrerelease(prereleaseId) }
  const last = current.length - 1
  if (/^\d+$/.test(current[last])) current[last] = String(Number(current[last]) + 1)
  else current.push('0')
  return { parsed, prerelease: current }
}

export function bumpVersion(current, release, { prereleaseId = '' }: any = {}) {
  if (!RELEASE_TYPES.includes(release)) {
    throw new Error(`未知的版本类型 "${release}"：可选 ${RELEASE_TYPES.join(' | ')}`)
  }
  if (prereleaseId && !/^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$/.test(prereleaseId)) {
    throw new Error(`无效的预发布标识 "${prereleaseId}"：只能包含字母、数字、连字符和点`)
  }
  const base = parseVersion(current)
  const hadPre = base.prerelease.length > 0
  const next = { major: base.major, minor: base.minor, patch: base.patch, prerelease: [], build: [] }

  // 对预发布版本执行正式递增：已经到对应基线就只去掉预发布标签（npm semver 语义）。
  if (release === 'patch') {
    if (hadPre) return formatVersion(next)
    next.patch += 1
    return formatVersion(next)
  }
  if (release === 'minor') {
    if (hadPre && base.patch === 0) return formatVersion(next)
    next.minor += 1
    next.patch = 0
    return formatVersion(next)
  }
  if (release === 'major') {
    if (hadPre && base.minor === 0 && base.patch === 0) return formatVersion(next)
    next.major += 1
    next.minor = 0
    next.patch = 0
    return formatVersion(next)
  }
  if (release === 'prerelease') {
    if (!hadPre) {
      next.patch += 1
      next.prerelease = startPrerelease(prereleaseId)
      return formatVersion(next)
    }
    const { prerelease } = bumpPrerelease(base, prereleaseId)
    next.prerelease = prerelease
    return formatVersion(next)
  }
  // prepatch / preminor / premajor：先抬基线，再挂预发布标签。
  if (release === 'prepatch') next.patch += 1
  else if (release === 'preminor') {
    next.minor += 1
    next.patch = 0
  } else {
    next.major += 1
    next.minor = 0
    next.patch = 0
  }
  next.prerelease = startPrerelease(prereleaseId)
  return formatVersion(next)
}

export function formatDate(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatVersionLine(info: any = {}) {
  const name = info.name || 'geini work'
  const version = info.version ? ` ${info.version}` : ''
  return `${name}${version}`
}

const RELEASE_HEADING_RE = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/gm

export function changelogVersions(text) {
  const entries = []
  const source = String(text ?? '')
  RELEASE_HEADING_RE.lastIndex = 0
  let match
  while ((match = RELEASE_HEADING_RE.exec(source))) {
    entries.push({ version: match[1], date: match[2] ?? null })
  }
  return entries
}

export function latestChangelogVersion(text) {
  const hit = changelogVersions(text).find(entry => entry.version !== 'Unreleased')
  return hit?.version ?? null
}

export function hasChangelogEntry(text, version) {
  return changelogVersions(text).some(entry => entry.version === version)
}

// 把 [Unreleased] 段落搬到新版本标题下；没有未发布内容时用 notes 或占位说明。
// 已存在同版本条目时直接报错，避免把历史发布悄悄覆盖掉。
// package-lock.json 的根包版本：npm 同时写在顶层 version 与 packages[""].version。
// 返回去重后的非空版本列表，缺失字段不报错（裁剪仓库或旧格式锁文件可能没有）。
export function lockfileRootVersions(text) {
  const lock = JSON.parse(String(text ?? ''))
  const found = []
  const add = value => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed && !found.includes(trimmed)) found.push(trimmed)
  }
  add(lock?.version)
  add(lock?.packages?.['']?.version)
  return found
}

// 把 package-lock.json 的根包版本同步到 version；只改这两个版本字段，
// 其余字段和缩进/换行风格原样保留。锁文件不是合法 JSON 时直接报错，避免发布时写坏它。
export function syncLockfileVersion(text, version) {
  const source = String(text ?? '')
  const next = String(version ?? '').trim()
  if (!isValidVersion(next)) throw invalid(next)
  const lock = JSON.parse(source)
  if (!lock || typeof lock !== 'object' || Array.isArray(lock)) {
    throw new Error('package-lock.json 内容不是 JSON 对象，无法同步版本号')
  }
  let changed = false
  if (typeof lock.version === 'string' && lock.version !== next) {
    lock.version = next
    changed = true
  }
  const root = lock.packages && typeof lock.packages === 'object' ? lock.packages[''] : null
  if (root && typeof root === 'object' && typeof root.version === 'string' && root.version !== next) {
    root.version = next
    changed = true
  }
  if (!changed) return source
  const indent = /\n([ \t]+)"/.exec(source)?.[1] ?? 2
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  let out = JSON.stringify(lock, null, indent)
  if (eol !== '\n') out = out.replace(/\n/g, eol)
  if (source.endsWith('\n')) out += eol
  return out
}

export function releaseChangelog(text, { version, date = formatDate(), notes = '' }: any = {}) {
  const next = String(version ?? '').trim()
  if (!isValidVersion(next)) throw invalid(next)
  const source = String(text ?? '').replace(/\r\n/g, '\n')
  if (hasChangelogEntry(source, next)) throw new Error(`CHANGELOG.md 已存在 ${next} 的条目，不能重复写入`)

  const heading = `## [${next}] - ${date}`
  const unreleasedMatch = /^## \[Unreleased\]\s*$/m.exec(source)

  if (unreleasedMatch) {
    const sectionStart = unreleasedMatch.index
    const bodyStart = sectionStart + unreleasedMatch[0].length
    const rest = source.slice(bodyStart)
    const nextHeading = /^## \[/m.exec(rest)
    const bodyEnd = nextHeading ? bodyStart + nextHeading.index : source.length
    const unreleasedBody = source.slice(bodyStart, bodyEnd).trim()
    const after = source.slice(bodyEnd).replace(/^\n+/, '')
    const content = (notes.trim() || unreleasedBody || `- 版本号更新到 ${next}`)
    const head = source.slice(0, sectionStart)
    const parts = [
      `${head.replace(/\n*$/, '')}`,
      '## [Unreleased]',
      `${heading}\n\n${content}`,
      after.replace(/\n+$/, ''),
    ].filter(Boolean)
    return `${parts.join('\n\n')}\n`
  }

  const content = notes.trim() || `- 版本号更新到 ${next}`
  const firstRelease = /^## \[/m.exec(source)
  if (firstRelease) {
    const before = source.slice(0, firstRelease.index).replace(/\n*$/, '')
    const after = source.slice(firstRelease.index).replace(/\n+$/, '')
    return `${before}\n\n## [Unreleased]\n\n${heading}\n\n${content}\n\n${after}\n`
  }
  const base = source.trim() ? source.replace(/\n*$/, '') : CHANGELOG_HEADER.trim()
  return `${base}\n\n## [Unreleased]\n\n${heading}\n\n${content}\n`
}
