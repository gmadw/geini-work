
// 事项（space）的落盘：工作区里的 .geini/spaces/<id>/ —— 与 .geini/ 一样属于运行时状态，
// 不进版本控制，但跟着工作区走：换个工作区就是另一批事项。
// 元数据在 space.json，简报在 context.md：分开存是为了"改简报"不必重写元数据、也不怕手改坏 JSON。

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  applyWrite,
  parseContext,
  revisionOf,
  spaceIdFromName,
} from '../core/assistant/space.ts'

const META = 'space.json'
const BRIEF = 'context.md'

export class SpaceError extends Error {
  declare code: any
  declare detail: any

  constructor(message, { code = 'space_error', detail = null }: any = {}) {
    super(message)
    this.name = 'SpaceError'
    this.code = code
    this.detail = detail
  }
}

export function spacesRoot(cwd) {
  return path.join(path.resolve(cwd), '.geini', 'spaces')
}

function spaceDir(cwd, id) {
  return path.join(spacesRoot(cwd), id)
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw new SpaceError(`读不出 ${file}：${error.message}`, { code: 'space_unreadable' })
  }
}

async function readMeta(file, fallbackId) {
  const text = await readText(file)
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    // 元数据被手改坏不该让整个列表失败：退回到目录名，简报本身还能读。
    return { id: fallbackId, name: fallbackId, goal: '', projects: [], corrupted: true }
  }
}

// 临时文件 + rename：写到一半被打断时，读者要么看到旧版，要么看到新版，不会读到半份简报。
async function writeAtomic(file, text) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, text, 'utf8')
  await rename(temp, file)
}

export async function listSpaces(cwd) {
  let entries
  try {
    entries = await readdir(spacesRoot(cwd), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw new SpaceError(`读不出事项目录：${error.message}`, { code: 'space_unreadable' })
  }
  const spaces = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const meta = await readMeta(path.join(spaceDir(cwd, entry.name), META), entry.name)
    spaces.push(meta ?? { id: entry.name, name: entry.name, goal: '', projects: [], updatedAt: 0 })
  }
  return spaces.sort((left, right) => Number(right.updatedAt ?? 0) - Number(left.updatedAt ?? 0))
}

function sameSpace(space, ref) {
  const wanted = String(ref ?? '').trim().toLowerCase()
  return space.id.toLowerCase() === wanted || String(space.name ?? '').toLowerCase() === wanted
}

export async function findSpace(cwd, ref) {
  const spaces = await listSpaces(cwd)
  const wanted = String(ref ?? '').trim()
  if (!wanted) throw new SpaceError('要指定事项（用 Space list 看现有事项）', { code: 'space_missing' })
  const found = spaces.find(space => sameSpace(space, wanted))
  if (!found) {
    throw new SpaceError(
      `没有事项「${wanted}」。现有：${spaces.map(space => space.name).join('、') || '(none)'}；` +
        '要新建就用 action: "create"。',
      { code: 'space_not_found' },
    )
  }
  return found
}

export async function readSpace(cwd, ref) {
  const space = await findSpace(cwd, ref)
  const context = await readText(path.join(spaceDir(cwd, space.id), BRIEF))
  return { space, context, sections: parseContext(context), revision: revisionOf(context) }
}

function normalizeProjects(projects) {
  if (!Array.isArray(projects)) return []
  return projects.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 12)
}

export async function createSpace(cwd, { name, goal = '', projects = [] }: any = {}) {
  const label = String(name ?? '').trim()
  if (!label) throw new SpaceError('事项名称不能为空：列表里要靠它认出这件事', { code: 'space_name_missing' })
  if (label.length > 60) throw new SpaceError('事项名称不要超过 60 个字', { code: 'space_name_too_long' })
  const id = spaceIdFromName(label)
  const dir = spaceDir(cwd, id)
  const existing = await readMeta(path.join(dir, META), id)
  if (existing) throw new SpaceError(`事项「${existing.name ?? id}」已存在，直接用它的名字写入即可`, { code: 'space_exists' })
  const now = Date.now()
  const space = { id, name: label, goal: String(goal ?? '').trim(), projects: normalizeProjects(projects), createdAt: now, updatedAt: now }
  await writeAtomic(path.join(dir, META), JSON.stringify(space, null, 2))
  const brief = path.join(dir, BRIEF)
  const text = await readText(brief)
  if (!text.trim()) await writeAtomic(brief, '')
  return space
}

export async function updateSpace(cwd, ref, { name, goal, projects }: any = {}) {
  const space = await findSpace(cwd, ref)
  const next = { ...space, updatedAt: Date.now() }
  if (name !== undefined) {
    const label = String(name ?? '').trim()
    if (!label) throw new SpaceError('事项名称不能为空', { code: 'space_name_missing' })
    if (label.length > 60) throw new SpaceError('事项名称不要超过 60 个字', { code: 'space_name_too_long' })
    next.name = label
  }
  if (goal !== undefined) next.goal = String(goal ?? '').trim()
  if (projects !== undefined) next.projects = normalizeProjects(projects)
  await writeAtomic(path.join(spaceDir(cwd, space.id), META), JSON.stringify(next, null, 2))
  return next
}

// 写入简报：revision 过期时抛冲突，并把当前内容一起带回去，供调用方在最新版本上合并。
export async function writeSpace(cwd, ref, { sections = {}, revision = null }: any = {}) {
  const { space, context, revision: current } = await readSpace(cwd, ref)
  const outcome = applyWrite(context, { sections, revision })
  if (outcome.conflict) {
    throw new SpaceError('简报已经被改过（revision 过期）', {
      code: 'space_conflict',
      detail: { revision: current, currentText: context },
    })
  }
  if (!outcome.ok) {
    throw new SpaceError(outcome.errors.join('；'), { code: 'space_invalid', detail: { revision: current } })
  }
  await writeAtomic(path.join(spaceDir(cwd, space.id), BRIEF), outcome.text)
  const updated = { ...space, updatedAt: Date.now() }
  await writeAtomic(path.join(spaceDir(cwd, space.id), META), JSON.stringify(updated, null, 2))
  return { space: updated, revision: outcome.revision, sections: outcome.sections }
}
