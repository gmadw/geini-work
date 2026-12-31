// pre_tool 政策阶段的纯逻辑：按工具名 + 结构化字段（路径 glob、域名/CIDR、命令参数、MCP 工具名、args）
// 做确定性 allow / ask / deny 裁决。匹配条件之间是 AND，单个条件的候选列表内是 OR；
// 多个规则命中按 deny > ask > allow 取最严。不碰文件系统与网络。

import { redactOutputSecrets } from './policy-regex.ts'

export const PRE_TOOL_MATCH_KEYS = ['tool', 'path', 'domain', 'command', 'args']
export const PRE_TOOL_ACTIONS = ['allow', 'ask', 'deny']
const PRE_TOOL_RANK = { allow: 0, ask: 1, deny: 2 }

const PRE_TOOL_PATH_FIELDS = ['file_path', 'filePath', 'path', 'paths', 'dir', 'cwd', 'dbPath', 'files', 'file', 'workdir', 'root', 'read_roots']
const PRE_TOOL_URL_FIELDS = ['url', 'urls', 'href', 'endpoint', 'domain', 'host', 'hostname']
const PRE_TOOL_COMMAND_FIELDS = ['command', 'cmd', 'script']

function toList(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean)
  const text = String(value).trim()
  return text ? [text] : []
}

function escapeRegexChar(ch) {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

const globCache = new Map()

function compileGlob(pattern, { pathMode = false, caseInsensitive = false }: any = {}) {
  const source = String(pattern ?? '')
  const key = `${pathMode ? 'p' : 's'}:${caseInsensitive ? 'i' : 'c'}:${source}`
  const cached = globCache.get(key)
  if (cached) return cached
  let out = '^'
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '*') {
      if (pathMode) {
        if (source[i + 1] === '*') {
          i += 1
          if (source[i + 1] === '/') {
            i += 1
            out += '(?:.*/)?'
          } else {
            // 末尾 ** 匹配剩余任意字符（含没有下一级分隔符的情况，如 ../** 匹配 ../a.txt）。
            out += '.*'
          }
        } else {
          out += '[^/]*'
        }
      } else {
        out += '.*'
      }
    } else if (ch === '?') {
      out += pathMode ? '[^/]' : '.'
    } else {
      out += escapeRegexChar(ch)
    }
  }
  out += '$'
  const regex = new RegExp(out, caseInsensitive ? 'i' : '')
  if (globCache.size > 500) globCache.clear()
  globCache.set(key, regex)
  return regex
}

// 按当前平台语义归一路径：只有 Windows 才把反斜杠当分隔符（POSIX 文件名合法含 \），
// 并剥离 Windows 扩展路径前缀、按盘符规则解析盘符相对路径。
export function normalizePolicyPath(cwd, raw, { platform = 'linux', windowsStyle = false }: any = {}) {
  const windows = windowsStyle === true || platform === 'win32'
  let value = String(raw ?? '').trim()
  if (!value) return ''
  let base = String(cwd ?? '').trim()
  if (windows) {
    value = value.replace(/\\/g, '/')
    base = base.replace(/\\/g, '/').replace(/\/+$/, '')
    if (value.startsWith('//?/')) value = value.slice(4)
    else if (value.startsWith('//./')) value = value.slice(4)
  } else {
    base = base.replace(/\/+$/, '')
  }
  const hasDrive = windows && /^[A-Za-z]:\//.test(value)
  const driveRelative = windows && !hasDrive && /^[A-Za-z]:/.test(value)
  const isAbs = value.startsWith('/') || hasDrive || (windows && value.startsWith('//'))
  let joined
  if (driveRelative) {
    const drive = value.slice(0, 1).toUpperCase()
    const rest = value.slice(2)
    const baseDrive = /^([A-Za-z]):/.exec(base)?.[1]?.toUpperCase()
    joined = baseDrive === drive ? `${base}/${rest}` : `${drive}:/${rest}`
  } else {
    joined = isAbs ? value : (base ? `${base}/${value}` : value)
  }
  const prefix = windows && /^[A-Za-z]:/.exec(joined)?.[0]
    ? /^[A-Za-z]:/.exec(joined)[0].toUpperCase()
    : (joined.startsWith('/') ? '/' : '')
  const parts = []
  for (const segment of joined.slice(prefix.length).split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  const body = parts.join('/')
  if (prefix === '/') return `/${body}`.replace(/\/+$/, '') || '/'
  return `${prefix}${body ? `/${body}` : ''}` || prefix
}

function collectPreToolCandidates(input, cwd, options: any = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const paths = []
  for (const field of PRE_TOOL_PATH_FIELDS) {
    for (const value of toList(source[field])) {
      const windows = options.windowsStyle === true || options.platform === 'win32'
      paths.push(windows ? value.replace(/\\/g, '/') : value)
      const resolved = normalizePolicyPath(cwd, value, options)
      if (resolved) paths.push(resolved)
    }
  }
  const commands = []
  for (const field of PRE_TOOL_COMMAND_FIELDS) {
    for (const value of toList(source[field])) commands.push(value.replace(/\s+/g, ' ').trim())
  }
  const hosts = []
  for (const field of PRE_TOOL_URL_FIELDS) {
    for (const raw of toList(source[field])) {
      let host = ''
      try {
        host = new URL(raw).hostname
      } catch {
        // 不是完整 URL：按裸域名 / 主机:端口 / 带路径写法提取，忽略非主机部分。
        host = ''
      }
      if (!host) {
        const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0].split('?')[0].split('#')[0]
        host = withoutScheme.replace(/^\[|\]$/g, '').replace(/:\d+$/, '')
      }
      host = String(host).replace(/^\[|\]$/g, '').toLowerCase()
      if (host) hosts.push(host)
    }
  }
  return { source, paths, commands, hosts }
}

function ipv4ToInt(value) {
  const parts = String(value ?? '').split('.')
  if (parts.length !== 4) return null
  let out = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const number = Number(part)
    if (number > 255) return null
    out = out * 256 + number
  }
  return out
}

function matchHostPattern(pattern, host) {
  const raw = String(pattern ?? '').trim().toLowerCase()
  if (!raw) return false
  if (raw.includes('/')) {
    const [base, bitsRaw] = raw.split('/')
    const bits = Number(bitsRaw)
    const hostNumber = ipv4ToInt(host)
    const baseNumber = ipv4ToInt(base)
    if (hostNumber === null || baseNumber === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false
    if (bits === 0) return true
    const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0
    return ((hostNumber & mask) >>> 0) === ((baseNumber & mask) >>> 0)
  }
  return compileGlob(raw, { caseInsensitive: true }).test(host)
}

function matchPreToolRule(rule, context) {
  const windows = context.windows === true
  const match = rule?.match ?? {}
  const facts = []
  if (match.tool !== undefined) {
    const patterns = toList(match.tool).map(pattern => compileGlob(pattern))
    if (!patterns.some(regex => regex.test(context.toolName))) return null
    facts.push(`tool=${context.toolName}`)
  }
  if (match.path !== undefined) {
    const patterns = toList(match.path).map(pattern => compileGlob(windows ? String(pattern).replace(/\\/g, '/') : pattern, { pathMode: true, caseInsensitive: true }))
    const hit = context.paths.find(candidate => patterns.some(regex => regex.test(candidate)))
    if (hit === undefined) return null
    facts.push(`path=${hit}`)
  }
  if (match.domain !== undefined) {
    const patterns = toList(match.domain)
    const hit = context.hosts.find(host => patterns.some(pattern => matchHostPattern(pattern, host)))
    if (hit === undefined) return null
    facts.push(`domain=${hit}`)
  }
  if (match.command !== undefined) {
    const patterns = toList(match.command).map(pattern => compileGlob(pattern.replace(/\s+/g, ' ').trim()))
    const hit = context.commands.find(command => patterns.some(regex => regex.test(command)))
    if (hit === undefined) return null
    facts.push(`command=${hit}`)
  }
  if (match.args !== undefined) {
    const entries = Object.entries(match.args ?? {})
    if (!entries.length) return null
    for (const [field, value] of entries) {
      const patterns = toList(value).map(pattern => compileGlob(pattern))
      const raw = context.source[field]
      const values = Array.isArray(raw)
        ? raw.map(item => (typeof item === 'string' ? item : JSON.stringify(item)))
        : raw !== undefined && raw !== null
          ? [typeof raw === 'string' ? raw : JSON.stringify(raw)]
          : []
      const hit = values.find(candidate => patterns.some(regex => regex.test(candidate)))
      if (hit === undefined) return null
      facts.push(`${field}=${hit}`)
    }
  }
  return facts
}

// 域名模式合法性：IPv4 CIDR（10.0.0.0/8）或主机名 glob（*.internal / api.example.com / IPv6 字面量）。
function validHostPattern(pattern) {
  const raw = String(pattern ?? '').trim().toLowerCase()
  if (!raw || raw.length > 200) return false
  if (raw.includes('/')) {
    const parts = raw.split('/')
    if (parts.length !== 2) return false
    if (ipv4ToInt(parts[0]) === null) return false
    return /^\d{1,2}$/.test(parts[1]) && Number(parts[1]) <= 32
  }
  if (raw === '*') return false
  const body = raw.startsWith('*.') ? raw.slice(2) : raw
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(body) || /^[0-9a-f:]+$/.test(body)
}

// 编译 pre_tool 规则的 match 对象；错误进 errors（与 content 规则统一收集，不抛异常）。
export function compilePreToolMatch(raw, where, errors) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${where}.match 必须是对象（可用条件：${PRE_TOOL_MATCH_KEYS.join(' / ')}）`)
    return null
  }
  const keys = Object.keys(raw)
  if (!keys.length) {
    errors.push(`${where}.match 至少要写一个匹配条件（${PRE_TOOL_MATCH_KEYS.join(' / ')}）`)
    return null
  }
  const out: any = {}
  let ok = true
  for (const key of keys) {
    if (!PRE_TOOL_MATCH_KEYS.includes(key)) {
      errors.push(`${where}.match.${key} 不是支持的匹配条件（支持 ${PRE_TOOL_MATCH_KEYS.join(' / ')}）`)
      ok = false
      continue
    }
    if (key === 'args') {
      const value = raw.args
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${where}.match.args 必须是对象：{ "字段名": "glob" 或 ["glob", ...] }`)
        ok = false
        continue
      }
      const clean: any = {}
      for (const [field, rawList] of Object.entries(value)) {
        const list = toList(rawList)
        if (!list.length) {
          errors.push(`${where}.match.args.${field} 必须是非空 glob 字符串或数组`)
          ok = false
          continue
        }
        if (list.some(item => item.length > 200)) {
          errors.push(`${where}.match.args.${field} 规则太长（上限 200 字符）`)
          ok = false
          continue
        }
        clean[field] = list
      }
      if (!Object.keys(clean).length) ok = false
      out.args = clean
      continue
    }
    const list = toList(raw[key])
    if (!list.length) {
      errors.push(`${where}.match.${key} 必须是非空字符串或字符串数组`)
      ok = false
      continue
    }
    if (list.some(item => item.length > 200)) {
      errors.push(`${where}.match.${key} 规则太长（上限 200 字符）`)
      ok = false
      continue
    }
    if (key === 'domain') {
      const badDomain = list.find(item => !validHostPattern(item))
      if (badDomain !== undefined) {
        errors.push(`${where}.match.domain 含非法模式 "${badDomain}"（支持主机名 glob 如 *.internal 或 IPv4 CIDR 如 10.0.0.0/8）`)
        ok = false
        continue
      }
    }
    out[key] = list
  }
  return ok ? out : null
}

// pre_tool 阶段执行：对预编译规则按上下文求值，返回 action + 命中列表（含脱敏后的匹配摘要）。
export function evaluatePreTool(rules = [], { toolName = '', input = {}, cwd = '', secrets = [], platform = 'linux', windowsStyle = false }: any = {}) {
  const context = { ...collectPreToolCandidates(input, cwd, { platform, windowsStyle }), toolName: String(toolName ?? ''), windows: windowsStyle === true || platform === 'win32' }
  const active = rules.filter(rule => rule?.stage === 'pre_tool')
  const hits = []
  let action = 'allow'
  for (const rule of active) {
    const facts = matchPreToolRule(rule, context)
    if (!facts) continue
    const summary = redactOutputSecrets(facts.join(' · '), secrets).text.replace(/\s+/g, ' ').slice(0, 160)
    hits.push({ id: rule.id, action: rule.action, reason: rule.reason, match: summary })
    if ((PRE_TOOL_RANK[rule.action] ?? 0) > (PRE_TOOL_RANK[action] ?? 0)) action = rule.action
  }
  return { stage: 'pre_tool', action: hits.length ? action : 'allow', hits, matched: hits.length > 0 }
}
