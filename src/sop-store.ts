// SOP 模板的读盘与运行记录落盘：项目级 <cwd>/.geini/sops 优先，用户级 ~/.geini/sops 兜底。
// 模板支持两种形态：<name>.json 单文件，或 <name>/sop.json（目录里还能放阶段用的说明/素材）。

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { normalizeSop } from '../core/assistant/sop.ts'

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function projectSopDir(cwd) {
  return path.join(path.resolve(cwd), '.geini', 'sops')
}

export function userSopDir() {
  return geiniPath('sops')
}

export function sopRunDir(cwd) {
  return path.join(projectSopDir(cwd), 'runs')
}

function sopDirs(cwd) {
  return [
    { dir: projectSopDir(cwd), scope: 'project' },
    { dir: userSopDir(), scope: 'user' },
  ]
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function readJson(file) {
  try {
    return { raw: JSON.parse(await readFile(file, 'utf8')) }
  } catch (error) {
    return { raw: null, error: error.code === 'ENOENT' ? '文件不存在' : `不是合法 JSON：${error.message}` }
  }
}

async function templateFiles(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const out = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
      out.push({ name: entry.name.slice(0, -5), file: path.join(dir, entry.name) })
    } else if (entry.isDirectory() && entry.name !== 'runs') {
      const file = path.join(dir, entry.name, 'sop.json')
      if (await exists(file)) out.push({ name: entry.name, file })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

// 列表给 Router / Perceive 看：读不出的模板也列出来并带 error，方便定位坏模板。
export async function listSops(cwd) {
  const seen = new Map()
  for (const { dir, scope } of sopDirs(cwd)) {
    for (const candidate of await templateFiles(dir)) {
      if (seen.has(candidate.name)) continue
      const loaded = await readJson(candidate.file)
      if (!loaded.raw) {
        seen.set(candidate.name, { name: candidate.name, scope, path: candidate.file, description: '', stages: 0, error: loaded.error })
        continue
      }
      const { sop, errors } = normalizeSop(loaded.raw, { fallbackName: candidate.name })
      seen.set(candidate.name, {
        name: candidate.name,
        scope,
        path: candidate.file,
        description: sop?.description ?? '',
        stages: sop?.stages.length ?? 0,
        ...(errors.length ? { error: errors.join('；') } : {}),
      })
    }
  }
  return [...seen.values()]
}

export async function loadSop(cwd, name) {
  const wanted = String(name ?? '').trim().replace(/\.json$/i, '')
  if (!SAFE_NAME.test(wanted)) {
    throw new Error(`SOP 名称不合法："${name}"。用字母、数字或 . _ -，不能带路径`)
  }
  for (const { dir, scope } of sopDirs(cwd)) {
    for (const file of [path.join(dir, `${wanted}.json`), path.join(dir, wanted, 'sop.json')]) {
      if (!(await exists(file))) continue
      const loaded = await readJson(file)
      if (!loaded.raw) throw new Error(`SOP「${wanted}」读不出：${loaded.error}（${file}）`)
      const { sop, errors } = normalizeSop(loaded.raw, { fallbackName: wanted })
      if (errors.length) throw new Error(`SOP「${wanted}」有误（${file}）：\n${errors.join('\n')}`)
      return { sop, path: file, scope }
    }
  }
  const available = (await listSops(cwd).catch(() => [])).map(item => item.name)
  throw new Error(
    `找不到 SOP「${wanted}」。${available.length ? `现有：${available.join('、')}` : '还没有任何 SOP 模板'}；` +
      `在 .geini/sops/${wanted}.json 写一份，或用 Sop action="list" 查看`,
  )
}

export async function writeSopRun(cwd, record) {
  const dir = sopRunDir(cwd)
  const file = path.join(dir, `${record.id}.json`)
  await mkdir(dir, { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(record, null, 2), 'utf8')
  await rename(temp, file)
  return file
}