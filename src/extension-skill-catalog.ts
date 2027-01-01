// 技能目录发现与技能可见性判定：独立于 ExtensionRegistry，避免扩展注册表本身继续膨胀。
import { readdir, access } from 'node:fs/promises'
import path from 'node:path'
import { AGENTS_HOME, sharedSkillDir } from './shared-agents.ts'
import { geiniPath } from './config.ts'
import { readSkillMeta, bundledSkillsDir, skillInvocationOf } from './skills.ts'
import { pathKey } from './path-identity.ts'

export const SKILL_FILE = 'SKILL.md'

export function extensionSkillDirs({ cwd, extraDirs = [], agentsHome = AGENTS_HOME, bundledDir = bundledSkillsDir() }) {
  const raw = [
    path.join(cwd, 'skills'),
    geiniPath('skills'),
    sharedSkillDir(agentsHome),
    ...(Array.isArray(extraDirs) ? extraDirs : []),
    ...(bundledDir ? [bundledDir] : []),
  ]
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) continue
    const full = path.resolve(item.trim())
    const key = pathKey(full)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(full)
  }
  return out
}

export async function scanSkillCatalog(dirs, priorCatalog) {
  const next = new Map()
  for (const dir of dirs) {
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      // 跳过点开头的隐藏目录：安装覆盖中的 .incoming-*/.prev-* 目录不能被误识别成可启用技能。
      if (!entry.isDirectory() || entry.name.startsWith('.') || next.has(entry.name)) continue
      const file = path.join(dir, entry.name, SKILL_FILE)
      try {
        await access(file)
      } catch {
        continue
      }
      const prior = priorCatalog.get(entry.name)
      let meta: any = null
      try {
        meta = await readSkillMeta(file)
      } catch {
        // 元数据读取失败（权限/并发覆盖）时保留旧条目属性；文件可访问性已在上面确认。
        meta = null
      }
      const invocation = meta
        ? skillInvocationOf(meta)
        : prior
          ? { invocation: prior.invocation ?? 'both', userInvocable: prior.userInvocable !== false, modelInvocable: prior.modelInvocable !== false }
          : { invocation: 'both', userInvocable: true, modelInvocable: true }
      const metaDescription = String(meta?.description ?? '').replace(/\s+/g, ' ').trim()
      next.set(entry.name, {
        dir: entry.name,
        name: String(meta?.name ?? '').trim() || prior?.name || entry.name,
        file,
        description: prior?.description ?? (metaDescription || undefined),
        ...invocation,
      })
    }
  }
  return next
}

export function carriedSkillEntry(name, skill) {
  return {
    dir: name,
    name,
    file: skill.file,
    description: skill.description,
    invocation: skill.invocation ?? 'both',
    userInvocable: skill.userInvocable !== false,
    modelInvocable: skill.modelInvocable !== false,
  }
}

export function skillInvocationFlags(entry) {
  const invocation = entry?.invocation ?? 'both'
  return {
    modelInvocable: entry?.modelInvocable !== false && invocation !== 'user' && invocation !== 'none',
    userInvocable: entry?.userInvocable !== false && invocation !== 'model' && invocation !== 'none',
  }
}

export function isModelVisibleSkill(entry) {
  return skillInvocationFlags(entry).modelInvocable
}
