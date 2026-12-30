import { readdir, readFile, open } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENTS_HOME, sharedSkillDir } from './shared-agents.ts'
import { geiniPath } from './config.ts'

// 随包/仓库内置技能目录（最低优先级）：排在项目、用户、共享与插件目录之后，先到先得。
export function bundledSkillsDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills')
}

function orderedSkillDirs({ cwd, extraDirs = [], agentsHome = AGENTS_HOME, bundledDir = bundledSkillsDir() }) {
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
    const key = process.platform === 'win32' ? full.toLowerCase() : full
    if (seen.has(key)) continue
    seen.add(key)
    out.push(full)
  }
  return out
}

// 当前生效技能对应的目录集合：给 workspaceBoundary 做“只读附加根”，禁用后下一次调用自然消失。
export function skillBaseDirs(skills) {
  const values = skills instanceof Map
    ? [...skills.values()]
    : Array.isArray(skills)
      ? skills
      : skills && typeof skills[Symbol.iterator] === 'function'
        ? [...skills]
        : []
  const dirs = []
  const seen = new Set()
  for (const item of values) {
    const file = typeof item?.file === 'string' ? item.file.trim() : ''
    if (!file) continue
    const dir = path.dirname(path.resolve(file))
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    dirs.push(dir)
  }
  return dirs
}

// 统一返回格式：先给 Location 与 Base directory 绝对路径，再给正文，模型可直接据此 Read references/scripts。
export function formatSkillOutput({ file, body }) {
  const abs = path.resolve(String(file ?? ''))
  return `Location: ${abs}\nBase directory: ${path.dirname(abs)}\n\n${String(body ?? '').trim()}`
}

function unquote(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text[text.length - 1] === text[0]) {
    return text.slice(1, -1)
  }
  return text
}

// `>` 折叠：相邻非空行用空格连接，空行保留为换行。`|` 字面量：原样保留换行。
function foldLines(lines) {
  let out = ''
  for (const line of lines) {
    if (!line) {
      if (out && !out.endsWith('\n')) out += '\n'
      continue
    }
    if (out && !out.endsWith('\n')) out += ' '
    out += line
  }
  return out
}

// 读取 `description: >` / `|-` 之后的缩进块；遇到回到父级的行就结束。
function readBlockScalar(lines, start, indicator) {
  const collected = []
  let indent = null
  let index = start
  for (; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim()) {
      collected.push('')
      continue
    }
    const leading = line.match(/^\s*/)[0].length
    if (indent === null) indent = leading
    if (leading < indent) break
    collected.push(line.slice(indent))
  }
  while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()
  const value = indicator === '|' ? collected.join('\n') : foldLines(collected)
  return { value: value.trim(), next: index }
}

export function parseFrontmatter(text) {
  if (!text.startsWith('---')) return { data: {}, body: text }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { data: {}, body: text }
  const raw = text.slice(3, end).trim()
  const bodyStart = text.indexOf('\n', end + 1)
  const body = bodyStart === -1 ? '' : text.slice(bodyStart + 1)
  const data: any = {}
  const lines = raw.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^([\w-]+):\s*(.*)$/)
    if (!match) continue
    const block = match[2].trim().match(/^[>|][+-]?\d*$/)
    if (block) {
      const scalar = readBlockScalar(lines, index + 1, block[0][0])
      data[match[1]] = scalar.value
      index = scalar.next - 1
      continue
    }
    data[match[1]] = unquote(match[2])
  }
  return { data, body }
}

export async function readSkillMeta(file) {
  const handle = await open(file, 'r')
  const chunk = Buffer.alloc(64 * 1024)
  let text = ''
  try {
    while (text.length < 1024 * 1024) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (!bytesRead) break
      text += chunk.subarray(0, bytesRead).toString('utf8')
      if (!text.startsWith('---')) return {}
      if (text.indexOf('\n---', 3) !== -1) return parseFrontmatter(text).data
    }
    return parseFrontmatter(text).data
  } finally {
    await handle.close()
  }
}

// 没有 description 时的兜底：取正文第一段（跳过标题与代码块），截到 240 字符。
// 这样没写 frontmatter 的技能也能在列表里说明自己是做什么的，不必手动补。
export function deriveDescription(text) {
  const { body } = parseFrontmatter(String(text ?? ''))
  const lines = body.split(/\r?\n/)
  const paragraph = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      if (paragraph.length > 0) break
      continue
    }
    if (/^```/.test(trimmed)) break
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (paragraph.length > 0) break
      continue
    }
    paragraph.push(trimmed.replace(/^[-*+]\s+/, ''))
    if (paragraph.join(' ').length >= 240) break
  }
  if (paragraph.length === 0) {
    const heading = lines.map(line => line.trim()).find(line => /^#{1,6}\s+/.test(line))
    if (heading) paragraph.push(heading.replace(/^#{1,6}\s+/, '').trim())
  }
  return paragraph.join(' ').slice(0, 240).trim()
}

export async function readSkillDescription(file) {
  const data: any = await readSkillMeta(file)
  const description = String(data.description ?? '').replace(/\s+/g, ' ').trim()
  if (description) return { ...data, description }
  try {
    return { ...data, description: deriveDescription(await readFile(file, 'utf8')) }
  } catch {
    // 读不到正文时仍然保留 frontmatter 里的 name；没有描述不影响技能被启用。
    return data
  }
}

export function skillDirs({ cwd, extraDirs = [], agentsHome = AGENTS_HOME, bundledDir = bundledSkillsDir() }) {
  return orderedSkillDirs({ cwd, extraDirs, agentsHome, bundledDir })
}

export async function loadSkills({ cwd, extraDirs = [], agentsHome = AGENTS_HOME, bundledDir = bundledSkillsDir() }) {
  const dirs = skillDirs({ cwd, extraDirs, agentsHome, bundledDir })
  const skills = new Map()

  for (const dir of dirs) {
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      // 忽略 .incoming-*/.prev-* 等覆盖过程的隐藏临时目录，避免安装中途把半成品目录暴露为技能。
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const file = path.join(dir, entry.name, 'SKILL.md')
      let data
      try {
        data = await readSkillDescription(file)
      } catch {
        continue
      }
      const name = data.name || entry.name
      if (skills.has(name)) continue
      skills.set(name, {
        name,
        description: data.description || '',
        file,
      })
    }
  }

  return skills
}

export function skillsIndex(skills) {
  if (!skills || skills.size === 0) return ''
  const lines = [...skills.values()].map(s => `- ${s.name}${s.description ? `: ${s.description}` : ''}`)
  return [
    '# Skills',
    'When a skill below matches the task, call the Skill tool with its name to load the full instructions before acting.',
    'The Skill tool output starts with Location and Base directory; use Read (or Grep/Glob) on that Base directory to read bundled references/ or scripts/ files.',
    '',
    ...lines,
  ].join('\n')
}

export function createSkillTool(skills) {
  return {
    name: 'Skill',
    readOnly: true,
    description:
      'Load a skill\'s full instructions by name. Use when a skill description matches the task. Returns Location and Base directory plus the body so bundled references/scripts can be read with file tools.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill name from the skill index' },
      },
      required: ['name'],
    },
    run: async (input, _context?) => {
      const skill = skills.get(input.name)
      if (!skill) {
        const available = [...skills.keys()].join(', ') || '(none)'
        throw new Error(`Unknown skill "${input.name}". Available: ${available}`)
      }
      const { body } = parseFrontmatter(await readFile(skill.file, 'utf8'))
      return formatSkillOutput({ file: skill.file, body })
    },
  }
}