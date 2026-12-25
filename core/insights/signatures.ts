// 把一次失败压成可聚类的签名：路径、端口、行号、UUID、引号内容全部归一化，
// 这样"同一类失败"才能跨会话被数出来，而不是被当成几十条不同错误。

import { redactSecrets } from './guards.ts'

export const ERROR_CLASSES = [
  'enoent',
  'eacces',
  'denied',
  'timeout',
  'conn',
  'exists',
  'edit-mismatch',
  'notfound',
  'exit-code',
  'unknown',
]

// 顺序即优先级：一条错误同时命中多个类别时，取更具体的前者。
const CLASS_RULES: any[] = [
  ['enoent', /ENOENT|no such file|cannot find the file|找不到文件/i],
  ['eacces', /EACCES|EPERM|access is denied|拒绝访问/i],
  ['denied', /permission denied|not permitted|权限/i],
  ['timeout', /ETIMEDOUT|timed out|timeout|超时/i],
  ['conn', /ECONNREFUSED|ECONNRESET|ENOTFOUND|socket hang up|网络/i],
  ['exists', /already exists|EEXIST|已存在/i],
  ['edit-mismatch', /old_string|does not match|matched \d+ times|not found in/i],
  ['notfound', /not found|未找到|no matches/i],
  ['exit-code', /exit code|退出码/i],
]

const ANSI = /\x1b\[[0-9;]*m/g
const URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"']+/gi
const WIN_PATH = /[a-z]:[\\/][^\s"']*/gi
const POSIX_PATH = /(?:~|\.{1,2})?\/[^\s"']+/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const HEX = /\b0x[0-9a-f]+\b/gi
const QUOTED = /"[^"]*"|'[^']*'|`[^`]*`/g
const NUMBER = /\b\d{2,}\b/g

export function classifyError(text) {
  const value = String(text ?? '')
  for (const [name, re] of CLASS_RULES) {
    if (re.test(value)) return name
  }
  return 'unknown'
}

export function errorSignature(text, { maxLen = 80 }: any = {}) {
  let value = redactSecrets(String(text ?? ''))
  value = value.replace(ANSI, '')
  value = value.replace(URL, '<url>')
  value = value.replace(WIN_PATH, '<path>')
  value = value.replace(POSIX_PATH, '<path>')
  value = value.replace(UUID, '<uuid>')
  value = value.replace(HEX, '<hex>')
  value = value.replace(QUOTED, '<str>')
  value = value.replace(NUMBER, '<n>')
  value = value.replace(/^\s*(?:error|错误)\s*[:：]\s*/i, '')
  value = value.replace(/\s+/g, ' ').trim()
  if (!value) return ''
  return value.length > maxLen ? `${value.slice(0, maxLen - 1)}…` : value
}
