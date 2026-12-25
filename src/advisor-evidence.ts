
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { resolveInside } from './path-guard.ts'
import { gitArgs } from './git-args.ts'
import { normalizeAdvisorInput } from '../core/advisor.ts'

const execFileAsync = promisify(execFile)
const MAX_FILE_CHARS = 16_000
const MAX_DIFF_CHARS = 16_000
const MAX_WEB_CHARS = 8_000
const TRANSCRIPT_WINDOW = 12
const MESSAGE_CHARS = 6_000

function blockText(block, { supportsImages = false }: any = {}) {
  if (block.type === 'text') return String(block.text ?? '')
  if (block.type === 'tool_use') return `[tool_use ${block.name} id=${block.id}]\n${JSON.stringify(block.input ?? {})}`
  if (block.type === 'tool_result') return `[tool_result id=${block.tool_use_id} error=${Boolean(block.is_error)}]\n${String(block.content ?? '')}`
  if (block.type === 'media' && String(block.mediaType ?? '').startsWith('image/')) {
    return `[image ${supportsImages ? 'attached' : 'omitted'}: ${block.name || block.path || 'attachment'}]`
  }
  if (block.type === 'image') {
    return `[image ${supportsImages ? 'attached' : 'omitted'}: inline]`
  }
  return ''
}

function messageText(message, options = {}) {
  const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
  return blocks.map(block => blockText(block, options)).filter(Boolean).join('\n').trim()
}

// 图片能力不靠猜：只有登记表显式 supportsImages 的顾问才转发原始图片，
// 其余模型仍拿到可核对的占位文本，避免把二进制塞进不支持的协议。
function imageAttachments(message) {
  if (typeof message.content === 'string') return []
  return (message.content ?? []).flatMap(block => {
    if (block?.type === 'media' && String(block.mediaType ?? '').startsWith('image/')) {
      return [{ block, path: block.path, name: block.name, mediaType: block.mediaType }]
    }
    if (block?.type === 'image' && block.source?.data) {
      return [{ block, name: block.name, mediaType: block.source.media_type, data: block.source.data }]
    }
    return []
  })
}

// 首条用户任务只认真正的文本，不把 Anthropic 形态里的 user/tool_result 当成用户原话。
function userText(message) {
  const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
  return blocks.filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('\n').trim()
}

function firstUserIndex(messages) {
  return messages.findIndex(message => message.role === 'user' && userText(message))
}

// 顾问最容易缺失的是两头：最早的用户任务和刚拿到的工具结果/错误。
// 先钉住这两条，再从最新往回填最近窗口；中间缺口单独计数，由 prompt 和 tool result 明说。
function transcriptEvidence(messages, originalIndex, options = {}) {
  const items = []
  const selected = new Set()
  const add = (index, source, anchor = false) => {
    if (index < 0 || selected.has(index)) return
    const value = messageText(messages[index], options)
    if (!value) return
    selected.add(index)
    items.push({
      source,
      ref: `message:${index + 1}`,
      text: value.slice(0, MESSAGE_CHARS),
      images: imageAttachments(messages[index]),
      anchor,
    })
  }
  if (originalIndex >= 0) add(originalIndex, 'user_original', true)
  let latest = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messageText(messages[index], options)) {
      latest = index
      break
    }
  }
  if (latest >= 0) add(latest, messages[latest].role === 'user' ? 'transcript_user' : 'transcript_assistant', true)
  for (let index = messages.length - 2; index >= 0 && items.length < TRANSCRIPT_WINDOW; index -= 1) {
    if (index === originalIndex) continue
    add(index, messages[index].role === 'user' ? 'transcript_user' : 'transcript_assistant')
  }
  let omittedMessages = 0
  for (let index = 0; index < messages.length; index += 1) {
    if (!selected.has(index) && messageText(messages[index], options)) omittedMessages += 1
  }
  return { items, omittedMessages }
}

function subagentSummaryEvidence(subagents = []) {
  return subagents.map(item => ({
    source: 'subagent_summary',
    ref: `subagent:${item.id}`,
    text: [
      `子代理 ${item.kind ?? 'task'} ${item.id}`,
      `状态：${item.endReason ?? (item.ok ? 'completed' : 'error')}；轮次：${item.rounds ?? '未知'}`,
      `用量：${item.usage?.total ?? '未知'} tokens；费用：${item.cost?.total ?? '未知'}`,
      `工具轨迹：${item.trace?.length ?? 0} 条；需要原始调用时请用 needMore { kind: 'subagent', id: '${item.id}' }。`,
    ].join('\n'),
  }))
}

function subagentTraceEvidence(subagents = [], id) {
  const item = subagents.find(candidate => String(candidate?.id ?? '') === String(id))
  if (!item) return null
  const lines = (item.trace ?? []).map(entry =>
    `round ${entry.round ?? '-'} ${entry.name ?? ''} ${entry.arg ?? ''} → ${entry.ok === false ? 'error' : entry.ok === true ? 'ok' : 'pending'}`
      + (entry.preview ? `\n${entry.preview}` : ''),
  )
  return {
    source: 'subagent_trace',
    ref: `subagent:${item.id}`,
    text: `子代理 ${item.kind ?? 'task'} ${item.id} 的工具轨迹：\n${lines.join('\n') || '（没有工具调用）'}`,
  }
}

function evictedSummaryEvidence(messages = []) {
  return messages.map((message, index) => ({
    source: 'evicted_summary',
    ref: `evicted:${index + 1}`,
    text: blockText({ type: 'text', text: typeof message.content === 'string' ? message.content : '' }).slice(0, 600)
      || (message.content ?? []).map(blockText).filter(Boolean).join('\n').slice(0, 600),
  }))
}

function evictedMessageEvidence(messages = [], id, options = {}) {
  const message = messages[id - 1]
  if (!message) return null
  const text = typeof message.content === 'string'
    ? message.content
    : (message.content ?? []).map(block => blockText(block, options)).filter(Boolean).join('\n')
  return { source: 'evicted_message', ref: `evicted:${id}`, text, images: imageAttachments(message) }
}

// 下钻取的是原文而不是摘要，所以这里不再截断：截断统一由 buildAdvisorPrompt 的字符预算负责。
function messageEvidence(messages, id, options = {}) {
  const message = messages[id - 1]
  if (!message) return null
  const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
  const value = blocks.map(block => blockText(block, options)).filter(Boolean).join('\n').trim()
  if (!value) return null
  return { source: message.role === 'user' ? 'transcript_user' : 'transcript_assistant', ref: `message:${id}`, text: value, images: imageAttachments(message) }
}

async function fileEvidence(cwd, files) {
  const items = []
  // Windows 的 cwd 可能是 8.3 短名，而 resolveInside 返回真实长路径；引用必须基于同一真实根目录。
  const realCwd = await realpath(cwd).catch(() => path.resolve(cwd))
  for (const name of files) {
    const resolved = await resolveInside(cwd, name)
    const body = await readFile(resolved, 'utf8')
    const clipped = body.slice(0, MAX_FILE_CHARS)
    const lines = clipped.split('\n')
    const numbered = lines.map((line, index) => `${index + 1}\t${line}`).join('\n')
    items.push({
      source: 'file',
      ref: `${path.relative(realCwd, resolved).split(path.sep).join('/')}:1-${lines.length}`,
      text: numbered + (body.length > clipped.length ? `\n[... ${body.length - clipped.length} more chars not read ...]` : ''),
    })
  }
  return items
}

async function diffEvidence(cwd) {
  try {
    const { stdout } = await execFileAsync('git', gitArgs(cwd, ['diff', '--no-ext-diff', '--unified=3', '--']), {
      cwd,
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    if (!stdout.trim()) return []
    return [{ source: 'git_diff', ref: 'git diff --no-ext-diff --unified=3 --', text: stdout.slice(0, MAX_DIFF_CHARS) }]
  } catch (error) {
    return [{ source: 'git_diff_unavailable', ref: 'git diff', text: `Unable to collect git diff: ${error.message}` }]
  }
}

export async function collectAdvisorEvidence({ cwd, messages, input, subagents = [], evictedMessages = [] }, { supportsImages = false }: any = {}) {
  const originalIndex = firstUserIndex(messages)
  const originalUserRequest = originalIndex >= 0 ? userText(messages[originalIndex]) : ''
  const transcript = transcriptEvidence(messages, originalIndex, { supportsImages })
  const normalized = normalizeAdvisorInput({ ...input, objective: input.objective || originalUserRequest || '' })
  const collected = [
    ...transcript.items,
    ...subagentSummaryEvidence(subagents),
    ...evictedSummaryEvidence(evictedMessages),
    ...await fileEvidence(cwd, normalized.files),
    ...(normalized.includeDiff ? await diffEvidence(cwd) : []),
  ]
  return {
    input: normalized,
    items: collected.map((item, index) => ({ ...item, id: `E${index + 1}` })),
    omittedMessages: transcript.omittedMessages,
    originalUserRequest,
  }
}

function refusedItem(request, reason) {
  const target = request.kind === 'message'
    ? `message:${request.id}`
    : request.kind === 'file'
      ? request.path
      : request.kind === 'subagent'
        ? `subagent:${request.id}`
        : request.kind === 'evicted'
          ? `evicted:${request.id}`
          : request.kind === 'web'
            ? `web:${request.query}`
            : 'git diff'
  return { source: 'drill_down_refused', ref: target, text: `宿主没能补上这份证据：${reason}` }
}

// 顾问点名要什么就取什么。取不到也要如实告诉它：静默少给一份，顾问会以为已经看过了。
async function resolveDrillDown(cwd, messages, request, subagents = [], evictedMessages = [], webSearch = null, options = {}) {
  if (request.kind === 'web') {
    if (typeof webSearch !== 'function') return refusedItem(request, '当前会话没有宿主联网通道')
    try {
      const body = String(await webSearch(request.query) ?? '').trim()
      if (!body) return refusedItem(request, '联网检索没有返回内容')
      return {
        source: 'web',
        ref: `web:${request.query}`,
        text: body.slice(0, MAX_WEB_CHARS) + (body.length > MAX_WEB_CHARS
          ? `\n[... ${body.length - MAX_WEB_CHARS} more chars not read ...]`
          : ''),
      }
    } catch (error) {
      return refusedItem(request, error.message)
    }
  }
  if (request.kind === 'evicted') {
    return evictedMessageEvidence(evictedMessages, request.id, options) ?? refusedItem(request, `没有找到 evicted:${request.id} 的原文`)
  }
  if (request.kind === 'subagent') {
    return subagentTraceEvidence(subagents, request.id) ?? refusedItem(request, `没有找到子代理 ${request.id} 的工具轨迹`)
  }
  if (request.kind === 'message') {
    return messageEvidence(messages, request.id, options) ?? refusedItem(request, `会话里没有 ${request.id} 号消息`)
  }
  if (request.kind === 'file') {
    try {
      const [item] = await fileEvidence(cwd, [request.path])
      return item
    } catch (error) {
      return refusedItem(request, error.message)
    }
  }
  const [item] = await diffEvidence(cwd)
  return item ?? refusedItem(request, '工作区没有未提交的改动（git diff 为空）')
}

export async function collectDrillDownEvidence({ cwd, messages = [], requests = [], subagents = [], evictedMessages = [], webSearch = null, supportsImages = false }) {
  const items = []
  for (const request of requests) {
    items.push(await resolveDrillDown(cwd, messages, request, subagents, evictedMessages, webSearch, { supportsImages }))
  }
  return { items: items.map((item, index) => ({ ...item, id: `D${index + 1}` })) }
}
