import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const SAFE_NAME = /[^A-Za-z0-9._-]+/g

function safePart(value, fallback) {
  const text = String(value ?? '').trim().replace(SAFE_NAME, '-').replace(/^[.-]+|[.-]+$/g, '')
  const clipped = text.length > 40 ? text.slice(0, 40).replace(/[.-]+$/g, '') : text
  return clipped || fallback
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

// 会话产物独立于会话 JSONL：大段全文放这里，主上下文只拿路径和摘要。
// 目录由调用方给出（通常 ~/.geini/projects/<workspace>/artifacts/<sessionId>）。
export async function saveSessionArtifact(dir, text, { prefix = 'artifact', extension = 'txt' }: any = {}) {
  if (!dir) return null
  await mkdir(dir, { recursive: true })
  const name = `${safePart(prefix, 'artifact')}-${stamp()}-${randomUUID().slice(0, 8)}.${safePart(extension, 'txt')}`
  const file = path.join(dir, name)
  await writeFile(file, String(text ?? ''), 'utf8')
  return file
}
