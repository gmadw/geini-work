import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { EVENTS, mergeHooks } from './hooks.js'

export const AGENTS_HOME = process.env.GEINI_AGENTS_HOME || path.join(homedir(), '.agents')

export const sharedSkillDir = (home = AGENTS_HOME) => path.join(home, 'skills')
const sharedHookDir = (home = AGENTS_HOME) => path.join(home, 'hooks')

const SCRIPT_EXT = /\.(?:js|mjs|cjs|py|sh|ps1|cmd|bat)$/i
const EVENT_RE = /\b(SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop)\b/i

export function normalizeSharedHooks(raw) {
  const source = raw?.hooks && typeof raw.hooks === 'object' && !Array.isArray(raw.hooks) ? raw.hooks : raw
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {}
  const normalized = {}
  for (const event of EVENTS) {
    const list = source[event]
    if (!Array.isArray(list)) continue
    const entries = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const hooks = Array.isArray(item.hooks) ? item.hooks : [item]
      for (const hook of hooks) {
        if (!hook || typeof hook.command !== 'string' || !hook.command.trim()) continue
        entries.push({
          matcher: item.matcher ?? hook.matcher,
          command: hook.command,
          timeout: item.timeout ?? hook.timeout,
        })
      }
    }
    if (entries.length) normalized[event] = entries
  }
  return normalized
}

function commandFor(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.py') return `${process.env.GEINI_PYTHON || 'python'} "${file}"`
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return `node "${file}"`
  if (ext === '.sh') return `sh "${file}"`
  if (ext === '.ps1') return `powershell -NoProfile -ExecutionPolicy Bypass -File "${file}"`
  return `"${file}"`
}

function eventFromScript(name, head) {
  const directive = head.match(/@(?:geini-)?hook[^\n]*/i)
  const found = directive?.match(EVENT_RE) ?? name.match(EVENT_RE) ?? head.match(EVENT_RE)
  if (!found) return null
  const event = EVENTS.find(item => item.toLowerCase() === found[1].toLowerCase())
  const matcher = directive?.match(/\bmatcher\s*[=:]\s*([A-Za-z0-9_|*]+)/i)?.[1]
  return { event, matcher }
}

async function discoverHooks(home) {
  const dir = sharedHookDir(home)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code !== 'ENOENT') return {}
    return {}
  }
  const discovered = {}
  for (const entry of entries) {
    if (!entry.isFile() || !SCRIPT_EXT.test(entry.name)) continue
    const file = path.join(dir, entry.name)
    let head = ''
    try {
      head = (await readFile(file, 'utf8')).slice(0, 4096)
    } catch {
      continue
    }
    const info = eventFromScript(entry.name, head)
    if (!info?.event) continue
    const item = { command: commandFor(file), timeout: 10_000 }
    if (info.matcher) item.matcher = info.matcher
    discovered[info.event] = [...(discovered[info.event] ?? []), item]
  }
  return discovered
}

export async function loadSharedHooks({ home = AGENTS_HOME } = {}) {
  const configured = {}
  for (const file of ['hooks.json', 'settings.json']) {
    let raw
    try {
      raw = await readFile(path.join(home, file), 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(`${path.join(home, file)} 不是有效的 JSON，请修正后重试`)
    }
    Object.assign(configured, mergeHooks(configured, normalizeSharedHooks(parsed)))
  }
  const discovered = await discoverHooks(home)
  const result = mergeHooks(configured)
  for (const [event, list] of Object.entries(discovered)) {
    if (!result[event]?.length) result[event] = list
  }
  return result
}
