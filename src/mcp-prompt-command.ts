// `/mcp-prompt` 命令实现：外部 MCP prompts 只能由用户显式选择后进入输入框。
// 流程：列目录 → 解析 server:name 与 key=value 参数 → 校验必填/未知参数 → 向服务器 prompts/get
// → 展示预览并由用户确认 → 写入输入框（不自动发送、不进系统提示、不暴露成模型工具）。
import {
  formatMcpPromptDraft,
  normalizeMcpPromptGetResult,
  parseMcpPromptArgTokens,
  resolveMcpPromptArguments,
  splitMcpPromptCommandLine,
} from '../core/mcp-prompts.ts'
import { mcpCapabilityError } from './mcp-client-shared.ts'

function promptCapableClients(ext) {
  const out = []
  for (const [name, entry] of ext?.enabledMcp ?? []) {
    if (!mcpCapabilityError(entry.client, 'prompts', 'prompts')) out.push({ name, entry })
  }
  return out
}

export function formatMcpPromptDirectory(entries) {
  if (!entries.length) return '(没有可用的 MCP prompt)'
  const lines = []
  for (const item of entries) {
    const args = (item.arguments ?? [])
      .map(arg => `${arg.name}${arg.required ? '(必填)' : ''}${arg.description ? `：${arg.description}` : ''}`)
      .join('；')
    lines.push(`- ${item.server}:${item.name}${item.description ? ` — ${item.description}` : ''}${args ? `\n  参数：${args}` : ''}`)
  }
  return lines.join('\n')
}

export async function listMcpPrompts(ext) {
  const entries = []
  const errors = []
  for (const { name, entry } of promptCapableClients(ext)) {
    try {
      const prompts = await entry.client.listPrompts()
      for (const prompt of prompts) entries.push({ ...prompt, server: name })
    } catch (error) {
      errors.push(`${name}: ${error.message}`)
    }
  }
  return { entries, errors }
}

function parseTarget(token) {
  const raw = String(token ?? '').trim()
  const at = raw.indexOf(':')
  if (at <= 0 || at === raw.length - 1) return null
  return { server: raw.slice(0, at).trim(), prompt: raw.slice(at + 1).trim() }
}

// 解析并拉取模板草稿（不涉及确认与插入，便于测试与其他宿主复用）。
export async function loadMcpPromptDraft(ext, targetToken, argTokens = []) {
  const target = parseTarget(targetToken)
  if (!target) throw new Error('目标需要写成 server:prompt（例如 /mcp-prompt docs:summarize topic=release）')
  const entry = ext?.enabledMcp?.get?.(target.server)
  if (!entry) throw new Error(`MCP 服务器 "${target.server}" 未启用。请先用 /mcp on ${target.server} 启用。`)
  const capabilityError = mcpCapabilityError(entry.client, 'prompts', 'prompts')
  if (capabilityError) throw capabilityError
  const prompts = await entry.client.listPrompts()
  const definition = prompts.find(item => item.name === target.prompt)
  if (!definition) {
    const available = prompts.map(item => `${target.server}:${item.name}`).join(', ') || `(服务器 ${target.server} 没有 prompt)`
    throw new Error(`未知 MCP prompt "${target.prompt}"。可用：${available}`)
  }
  const parsed = parseMcpPromptArgTokens(argTokens)
  if (!parsed.ok) throw new Error(`参数格式错误：${parsed.errors.join('；')}`)
  const resolved = resolveMcpPromptArguments(definition.arguments ?? [], parsed.args)
  if (!resolved.ok) throw new Error(resolved.error)
  const result = await entry.client.getPrompt(definition.name, resolved.args)
  const normalized = normalizeMcpPromptGetResult(result, { serverName: target.server, promptName: definition.name })
  const draft = formatMcpPromptDraft({
    serverName: target.server,
    promptName: definition.name,
    messages: normalized.messages,
    arguments: resolved.args,
  })
  return {
    server: target.server,
    prompt: definition.name,
    description: normalized.description || definition.description || '',
    arguments: resolved.args,
    messages: normalized.messages,
    draft,
  }
}

// 交互命令入口：返回结果对象；未传入确认/插入通道（非交互宿主）时只预览、不写入任何输入。
export async function runMcpPromptCommand(ext, arg, { output, choose, insertInput }: any = {}) {
  const say = text => output?.(text)
  if (!ext?.enabledMcp || ext.enabledMcp.size === 0) {
    say('当前没有已启用的 MCP 服务器。先用 /mcp on <名称> 启用声明 prompts 能力的服务器。')
    return { ok: false, reason: 'no-servers' }
  }
  const split = splitMcpPromptCommandLine(arg)
  if (!split.ok) {
    say(`${split.error}。用法：/mcp-prompt <server>:<prompt> [key=value ...]`)
    return { ok: false, reason: 'parse-error', error: split.error }
  }
  const [targetToken, ...argTokens] = split.tokens
  if (!targetToken) {
    const { entries, errors } = await listMcpPrompts(ext)
    say(entries.length ? formatMcpPromptDirectory(entries) : '(没有可用的 MCP prompt)')
    if (errors.length) say(`部分服务器列目录失败：${errors.join('；')}`)
    say('用法：/mcp-prompt <server>:<prompt> [key=value ...]（参数先确认，再插入输入框）')
    return { ok: true, listed: true, entries, errors }
  }
  let loaded
  try {
    loaded = await loadMcpPromptDraft(ext, targetToken, argTokens)
  } catch (error) {
    say(error.message)
    return { ok: false, reason: 'load-error', error: error.message }
  }
  const preview = loaded.draft.length > 1200 ? `${loaded.draft.slice(0, 1200)}…` : loaded.draft
  say(`MCP prompt ${loaded.server}:${loaded.prompt}${loaded.description ? ` — ${loaded.description}` : ''}`)
  say('预览（外部 MCP 模板，确认后才会写入输入框；不会自动发送，也不会进入系统提示）：')
  say(preview)
  if (typeof choose !== 'function') {
    say('当前宿主没有交互确认通道：未写入输入框。请在交互终端/TUI 中运行，或复制上面的预览自行决定。')
    return { ok: true, confirmed: false, inserted: false, ...loaded }
  }
  const answer = await choose(`确认使用 MCP prompt ${loaded.server}:${loaded.prompt}？`, [
    { value: 'insert', label: '插入输入框（可编辑，不自动发送）', description: `${loaded.messages.length} 条消息，${loaded.draft.length} 字符` },
    { value: 'cancel', label: '取消（不写入任何内容）' },
  ], null)
  if (answer !== 'insert') {
    say('已取消：没有写入输入框。')
    return { ok: true, confirmed: false, inserted: false, ...loaded }
  }
  if (typeof insertInput === 'function') {
    insertInput(loaded.draft)
    say('已插入输入框：请检查参数与内容后自行发送。')
    return { ok: true, confirmed: true, inserted: true, ...loaded }
  }
  say('当前宿主没有输入框插入通道：请复制上面的草稿后自行发送。')
  return { ok: true, confirmed: true, inserted: false, ...loaded }
}
