// 浏览器拖进来的文件夹只能以「文件内容」形式到达：把相对路径与字节落到临时目录，
// 后续安装仍走 installSkill 的同一条路径（找 SKILL.md、装完删除），不另开一套逻辑。
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertPrivateDir, privateTempDir } from './private-fs.ts'

export const STAGE_ROOT = privateTempDir('skill-stage')
const MAX_FILES = 800
const MAX_BYTES = 20 * 1024 * 1024
const TTL_MS = 2 * 60 * 60 * 1000

function safeRelative(raw) {
  const value = String(raw ?? '').replace(/\\/g, '/').trim()
  if (!value || value.startsWith('/') || /^[a-z]:/i.test(value)) {
    throw new Error(`上传路径不合法：${raw}`)
  }
  const parts = value.split('/').filter(part => part && part !== '.')
  if (!parts.length || parts.some(part => part === '..')) {
    throw new Error(`上传路径不合法：${raw}`)
  }
  return parts.join('/')
}

export async function stageSkillUpload(body: any = {}) {
  const list = Array.isArray(body.files) ? body.files : []
  if (!list.length) throw new Error('没有收到文件，拖入文件夹或 .zip 再试。')
  if (list.length > MAX_FILES) throw new Error(`文件太多（${list.length} 个），上限 ${MAX_FILES} 个。`)

  await assertPrivateDir(STAGE_ROOT)
  const root = await mkdtemp(path.join(STAGE_ROOT, 'incoming-'))
  let bytes = 0
  let first = ''
  try {
    for (const item of list) {
      const relative = safeRelative(item?.path)
      if (!first) first = relative.split('/')[0]
      const data = Buffer.from(String(item?.data ?? ''), 'base64')
      bytes += data.length
      if (bytes > MAX_BYTES) throw new Error(`内容太大（超过 ${Math.round(MAX_BYTES / 1024 / 1024)} MB），请只放技能目录或压缩包。`)
      const target = path.join(root, relative)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, data)
    }

    // 单个 .zip：交给 installSkill 解压，保持与手填路径完全一致。
    if (list.length === 1 && /\.zip$/i.test(first)) {
      const file = path.join(root, safeRelative(list[0].path))
      return { source: file, name: first.replace(/\.zip$/i, ''), files: 1, bytes }
    }
    return { source: root, name: first || 'skill', files: list.length, bytes }
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export function isStagedPath(target) {
  const value = String(target ?? '')
  if (!value) return false
  const rel = path.relative(STAGE_ROOT, path.resolve(value))
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

// 安装成功或放弃后删掉这一次的上传目录；按路径前缀只清自己那层。
export async function removeStaged(target) {
  if (!isStagedPath(target)) return
  const abs = path.resolve(target)
  const rel = path.relative(STAGE_ROOT, abs)
  const top = path.join(STAGE_ROOT, rel.split(path.sep)[0])
  await rm(top, { recursive: true, force: true }).catch(() => {})
}

export async function pruneStages(now = Date.now()) {
  const entries = await readdir(STAGE_ROOT, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const abs = path.join(STAGE_ROOT, entry.name)
    const info = await stat(abs).catch(() => null)
    if (info && now - info.mtimeMs > TTL_MS) await rm(abs, { recursive: true, force: true }).catch(() => {})
  }
}
