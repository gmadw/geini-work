// 扩展名的识别与提示词渲染：纯函数，方便单测，不碰文件系统。

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 名字里的 - _ 和空格视为同一种分隔符：用户写 "deep research" 或 "deep_research" 也认。
function looseBody(name) {
  const parts = String(name)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(escapeRegExp)
  return parts.join('[-_\\s]?')
}

const LEFT = '(^|[^\\w.-])'
const RIGHT = '(?=$|[^\\w.-])'
const VERB = '(?<![不别])(?:用一下|用|使用|调用|启用|开启|打开|加载|试试|连上|连接|通过|借助)'
const SKILL_NOUN = '(?:技能|skill|工具|扩展|插件|plugin)'
const SERVER_NOUN = '(?:mcp|server|服务器)'
const QUOTE_OPEN = '[「“"\'`]'
const QUOTE_CLOSE = '[」”"\'`]'

function build(source) {
  return new RegExp(source, 'i')
}

function quoted(body) {
  return build(`${QUOTE_OPEN}\\s*${body}\\s*${QUOTE_CLOSE}`)
}

function plain(body) {
  return build(`${LEFT}${body}${RIGHT}`)
}

function sigil(body, marks) {
  return build(`${LEFT}[${marks}]\\s*${body}${RIGHT}`)
}

// "用 alpha"、"使用「alpha」"：动词后面直接跟名字，是用户最常见的手写方式。
function verbFirst(body) {
  return build(`${VERB}\\s*${QUOTE_OPEN}?${body}${QUOTE_CLOSE}?${RIGHT}`)
}

// "alpha 技能" / "alpha 服务器"
function nounAfter(body, noun) {
  return build(`${LEFT}${body}\\s*${QUOTE_CLOSE}?\\s*${noun}`)
}

// "技能：alpha" / "MCP alpha"
function nounBefore(body, noun) {
  return build(`${noun}\\s*[:：]?\\s*${QUOTE_OPEN}?\\s*${body}${QUOTE_CLOSE}?`)
}

export function mentionsSkill(text, name) {
  if (!name) return false
  const haystack = String(text ?? '')
  const body = looseBody(name)
  return [
    sigil(body, '$#'),
    quoted(body),
    nounAfter(body, SKILL_NOUN),
    nounBefore(body, SKILL_NOUN),
    verbFirst(body),
    plain(body),
  ].some(pattern => pattern.test(haystack))
}

export function mentionsMcp(text, name) {
  if (!name) return false
  const haystack = String(text ?? '')
  const body = looseBody(name)
  // MCP 名字常是 search / memory 这种普通词，所以只认明确信号，不做裸名字匹配。
  return [
    sigil(body, '@'),
    quoted(body),
    nounAfter(body, SERVER_NOUN),
    nounBefore(body, SERVER_NOUN),
    verbFirst(body),
  ].some(pattern => pattern.test(haystack))
}

export function summarizeNames(names, limit = 80) {
  if (names.length <= limit) return names.join('、')
  return `${names.slice(0, limit).join('、')} 等 ${names.length} 个`
}

export function extensionPromptBlock({
  skills = [],
  servers = [],
  enabledSkills = [],
  enabledServers = [],
  mentioned = null,
  selectedSkills = [],
  selectedServers = [],
}: any = {}) {
  if (skills.length === 0 && servers.length === 0) return ''
  const offSkills = skills.filter(name => !enabledSkills.includes(name))
  const offServers = servers.filter(name => !enabledServers.includes(name))
  const mentionedSkills = mentioned?.skills ?? []
  const mentionedServers = mentioned?.mcp ?? []

  const lines = [
    '# 扩展（Skills 与 MCP）',
    '',
    '技能与 MCP 服务器默认全部关闭，按需开启，不要一次性全开。',
    '',
    `- 已开启技能：${enabledSkills.length ? enabledSkills.join('、') : '无'}`,
    `- 已开启 MCP：${enabledServers.length ? enabledServers.join('、') : '无'}`,
    `- 未开启技能（${offSkills.length} 个）：${offSkills.length ? summarizeNames(offSkills) : '无'}`,
    `- 未开启 MCP 服务器（${offServers.length} 台）：${offServers.length ? summarizeNames(offServers) : '无'}`,
    '',
  ]

  if (selectedSkills.length || selectedServers.length) {
    const named = [
      selectedSkills.length
        ? `技能 ${selectedSkills.map(skill => `${skill.name}${skill.description ? `（${skill.description}）` : ''}`).join('、')}`
        : '',
      selectedServers.length
        ? `MCP ${selectedServers.map(server => `${server.name}${server.tools.length ? `（工具：${server.tools.join('、')}）` : ''}`).join('、')}`
        : '',
    ]
      .filter(Boolean)
      .join('；')
    lines.push(
      `用户已通过斜杠命令或选择器明确指定：${named}。`,
      '完成本轮请求时必须先调用 Skill 工具加载指定技能，并在需要对应能力时直接调用指定 MCP 服务器的工具；即使用户这条消息没有重复点名，也要按指定执行。不要调用 Extensions 的 list/enable 重复确认，也不要把这些扩展报告为“未开启”。',
      '',
    )
  }

  if (mentionedSkills.length || mentionedServers.length) {
    const named = [
      mentionedSkills.length ? `技能 ${mentionedSkills.join('、')}` : '',
      mentionedServers.length ? `MCP ${mentionedServers.join('、')}` : '',
    ]
      .filter(Boolean)
      .join('，')
    lines.push(
      `本轮用户点名：${named}，已经自动开启。直接用（技能用 Skill 工具加载），不要调用 Extensions 的 list/enable 再确认，也不要再去找别的技能或 MCP。`,
      '',
    )
  }

  lines.push(
    '需要找技能或服务器时调用 Extensions 工具：',
    '- `{"action":"list"}` 查看全部条目、描述与开关状态（一次即可，不要反复检索）',
    '- `{"action":"enable","type":"skill","name":"..."}` 开启技能并取回完整 SKILL.md',
    '- `{"action":"enable","type":"mcp","name":"..."}` 连接服务器，它的工具在下一步可用',
    '- 用户没点名时才需要 list；点名或已经开启的直接用，不要为了确认再查一遍。',
    '- 开启后的技能可用 Skill 按名加载（返回 Location、Base directory 与正文），也可用 Read/Grep 读取 Base directory 下的 references/ 或 scripts/ 文件（技能目录只读）。',
  )
  return lines.join('\n')
}
