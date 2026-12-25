import { readFile } from 'node:fs/promises'
import path from 'node:path'

// 会话记录里的实测统计：只数出现过的工具、命令、文件类型和消息语言。

export function topEntries(map, limit) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, limit)
}

function countOf(text, pattern) {
  return (String(text).match(pattern) ?? []).length
}

function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim())
    .filter(Boolean)
    .join('\n')
}

function commandVerb(command) {
  const first = String(command).trim().split(/\s+/)[0] ?? ''
  if (!first || first.startsWith('-') || first.startsWith('$')) return ''
  const verb = path.basename(first.replace(/["']/g, '')).replace(/\.exe$/i, '')
  return verb && verb.length <= 24 ? verb : ''
}

export async function usageFacts(projects, { maxSessions = 12, maxBytes = 8 * 1024 * 1024 }: any = {}) {
  const files = projects
    .flatMap(project => project.files)
    .sort((a, b) => b.mtime - a.mtime)
  const picked = []
  let bytes = 0
  for (const file of files) {
    if (picked.length >= maxSessions || (picked.length > 0 && bytes + file.size > maxBytes)) break
    picked.push(file)
    bytes += file.size
  }

  const tools = new Map()
  const verbs = new Map()
  const exts = new Map()
  const commands = new Map()
  let messages = 0
  let chinese = 0
  let english = 0
  let other = 0
  let first = ''
  let last = ''

  for (const file of picked) {
    let raw = ''
    try {
      raw = await readFile(file.file, 'utf8')
    } catch {
      continue
    }
    for (const line of raw.split('\n')) {
      if (!line) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event.type !== 'message' || !event.message) continue
      const { message } = event
      const day = typeof event.ts === 'string' ? event.ts.slice(0, 10) : ''
      if (message.role === 'user') {
        const text = messageText(message.content)
        if (!text) continue
        messages++
        const cjk = countOf(text, /[\u3400-\u9fff]/g)
        const latin = countOf(text, /[A-Za-z]/g)
        if (cjk > 0 && cjk * 4 >= latin) chinese++
        else if (latin > 0) english++
        else other++
        if (day) {
          if (!first || day < first) first = day
          if (!last || day > last) last = day
        }
        const command = text.match(/^\/([\w-]+)/)
        if (command) commands.set(command[1], (commands.get(command[1]) ?? 0) + 1)
      } else if (message.role === 'assistant' && Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block?.type !== 'tool_use') continue
          tools.set(block.name, (tools.get(block.name) ?? 0) + 1)
          const command = block.input?.command
          if (typeof command === 'string') {
            const verb = commandVerb(command)
            if (verb) verbs.set(verb, (verbs.get(verb) ?? 0) + 1)
          }
          const filePath = block.input?.file_path
          if (typeof filePath === 'string') {
            const ext = path.extname(filePath).toLowerCase()
            if (ext) exts.set(ext, (exts.get(ext) ?? 0) + 1)
          }
        }
      }
    }
  }

  return {
    sessions: picked.length,
    messages,
    first,
    last,
    tools: topEntries(tools, 8),
    verbs: topEntries(verbs, 8),
    exts: topEntries(exts, 5),
    commands: topEntries(commands, 6),
    languages: { chinese, english, other },
  }
}
