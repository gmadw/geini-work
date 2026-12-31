
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { applyEol, dominantEol, normalizeEol, replacePreservingEol } from '../core/eol.ts'
import { editMismatchMessage, unreadEditMessage } from '../core/edit-feedback.ts'
import { editDiagnostics } from './edit-diagnostics.ts'
import { readEditableText } from './text-file.ts'
import { resolveWorkspaceReadPath, resolveWorkspaceWritePath } from './workspace-roots.ts'

export async function writeTool(input, ctx) {
  const file = resolveWorkspaceWritePath(ctx.cwd, input.file_path)
  let before = ''
  let meta = null
  try {
    meta = await readEditableText(file)
    before = meta.text
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const content = meta
    ? (meta.bom ? '\uFEFF' : '') + applyEol(input.content, dominantEol(before))
    : input.content
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  const diagnostics = ctx.config?.aciStaticDiagnostics === false ? '' : editDiagnostics(file, before, input.content)
  return `Wrote ${input.content.length} bytes to ${file}${diagnostics}`
}

export async function editTool(input, ctx) {
  const file = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.file_path)
  const { old_string: oldStr, new_string: newStr, replace_all: replaceAll } = input
  if (typeof oldStr !== 'string' || oldStr.length === 0) {
    throw new Error('old_string must be a non-empty string')
  }
  if (oldStr === newStr) throw new Error('old_string and new_string are identical')

  const { text: original, bom } = await readEditableText(file)
  if (ctx.config?.aciStrictEdit === true && !ctx.readFiles?.has(file)) {
    throw new Error(unreadEditMessage(file, original, oldStr))
  }
  const normalized = normalizeEol(original)
  const count = normalized.split(normalizeEol(oldStr)).length - 1
  if (count === 0) throw new Error(ctx.config?.aciEditFeedback === false ? `old_string not found in ${file}` : editMismatchMessage(file, original, oldStr))
  if (count > 1 && !replaceAll) {
    throw new Error(`old_string matched ${count} times; add context or set replace_all`)
  }

  const replaced = replacePreservingEol(original, oldStr, newStr, { replaceAll: replaceAll === true })
  const next = (bom ? '\uFEFF' : '') + replaced.text
  await writeFile(file, next, 'utf8')
  const diagnostics = ctx.config?.aciStaticDiagnostics === false ? '' : editDiagnostics(file, original, next)
  return `Updated ${file} (${replaceAll ? count : 1} replacement(s))${diagnostics}`
}
