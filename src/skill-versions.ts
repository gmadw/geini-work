// 技能内容寻址版本库：~/.geini/skill-versions/<sha256>/SKILL.md 存不可变快照。
// accept 用 baseSha256 做乐观锁，回滚可切回任一历史 sha256；索引只记录历史指针，不复制正文。
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { sha256Hex } from '../core/sha256.ts'
import { loadSkills } from './skills.ts'

export function skillContentSha(body) {
  return sha256Hex(String(body ?? ''))
}

export function skillVersionsDir() {
  return geiniPath('skill-versions')
}

export function skillVersionFile(sha) {
  return path.join(skillVersionsDir(), String(sha), 'SKILL.md')
}

function historyFile() {
  return path.join(skillVersionsDir(), 'history.json')
}

async function writeAtomic(file, content) {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(temp, content, 'utf8')
  await rename(temp, file)
}

export async function snapshotSkillVersion(body) {
  const text = String(body ?? '')
  const sha = skillContentSha(text)
  const file = skillVersionFile(sha)
  await mkdir(path.dirname(file), { recursive: true })
  try {
    await writeFile(file, text, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    // 内容寻址：同 sha 必须同内容；不一致说明目录被外部篡改，拒绝静默复用。
    const existing = await readFile(file, 'utf8')
    if (skillContentSha(existing) !== sha) throw new Error(`技能版本快照损坏：${file} 内容与哈希 ${sha} 不符`)
  }
  return sha
}

export async function listSkillVersions() {
  let names
  try {
    names = await readdir(skillVersionsDir())
  } catch {
    return []
  }
  return names.filter(name => /^[a-f0-9]{64}$/.test(name)).sort()
}

export async function resolveSkillVersionSha(prefix) {
  const wanted = String(prefix ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{6,64}$/.test(wanted)) throw new Error(`版本哈希无效：${prefix}（需要至少 6 位十六进制 sha256）`)
  if (wanted.length === 64) return wanted
  const matches = (await listSkillVersions()).filter(sha => sha.startsWith(wanted))
  if (!matches.length) throw new Error(`找不到技能版本 ${prefix}：~/.geini/skill-versions 下没有匹配快照`)
  if (matches.length > 1) throw new Error(`版本前缀 ${prefix} 命中 ${matches.length} 个快照：${matches.slice(0, 5).join(', ')}`)
  return matches[0]
}

export async function readSkillVersion(shaOrPrefix) {
  const sha = await resolveSkillVersionSha(shaOrPrefix)
  try {
    return { sha, body: await readFile(skillVersionFile(sha), 'utf8') }
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`找不到技能版本快照 ${sha}`)
    throw error
  }
}

async function loadHistory() {
  try {
    const parsed = JSON.parse(await readFile(historyFile(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export async function recordSkillHistory(name, entry) {
  const history = await loadHistory()
  const list = Array.isArray(history[name]) ? history[name] : []
  const next = [...list]
  const sha = String(entry?.sha ?? '')
  if (sha) {
    const existing = next.findIndex(item => item.sha === sha && item.action === entry.action)
    const item = { ...entry, at: entry.at ?? new Date().toISOString() }
    if (existing >= 0) next[existing] = item
    else next.push(item)
  }
  history[name] = next.slice(-100)
  await writeAtomic(historyFile(), `${JSON.stringify(history, null, 2)}\n`)
}

export async function skillHistoryFor(name) {
  const history = await loadHistory()
  return Array.isArray(history[name]) ? history[name] : []
}

// 回滚：把技能文件原子切到指定历史 sha256；切换前先给当前内容也留快照，支持再次回滚。
export async function rollbackSkillVersion({ cwd, name, sha: shaPrefix, target = 'project' }: any = {}) {
  const skillName = String(name ?? '').trim()
  if (!skillName) throw new Error('rollback 需要技能名：geini skill review --rollback <name> --to <sha256>')
  const skills = await loadSkills({ cwd })
  const skill = skills.get(skillName)
  if (!skill?.file) throw new Error(`找不到已安装的技能 "${skillName}"，无法回滚`)
  let version
  try {
    version = await readSkillVersion(shaPrefix)
  } catch (error) {
    throw new Error(error.message)
  }
  let currentBody = ''
  try {
    currentBody = await readFile(skill.file, 'utf8')
  } catch {
    currentBody = ''
  }
  const previousSha = currentBody ? await snapshotSkillVersion(currentBody) : null
  await writeAtomic(skill.file, version.body)
  const at = new Date().toISOString()
  if (previousSha) await recordSkillHistory(skillName, { sha: previousSha, at, file: skill.file, action: 'before-rollback' })
  await recordSkillHistory(skillName, { sha: version.sha, at, file: skill.file, action: 'rollback' })
  return { name: skillName, file: skill.file, sha: version.sha, previousSha, target }
}
