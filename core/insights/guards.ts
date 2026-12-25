// 记忆与报告的写入闸门：凭据识别、脱敏、记忆文本校验。
// 记忆会进系统提示、缓存和可提交的报告，所以宁可误杀也不能漏放。

export const SECRET_PATTERNS = [
  { kind: 'openai-key', re: /sk-[A-Za-z0-9_-]{16,}/g },
  { kind: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{20,}/g },
  { kind: 'aws-key', re: /AKIA[0-9A-Z]{16}/g },
  { kind: 'slack-token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'bearer', re: /Bearer\s+[A-Za-z0-9._-]{20,}/gi },
  { kind: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'jwt', re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  {
    kind: 'assignment',
    re: /(?:api[_-]?key|secret|pass(?:word|wd)?|token|cookie)\s*[:=]\s*["']?[^\s"',;]{8,}/gi,
  },
  { kind: 'hex', re: /\b[0-9a-fA-F]{32,}\b/g },
  // 不把 "/" 放进字符类：否则长路径会被当成 base64 抹掉，签名就失去意义。
  { kind: 'base64', re: /(?<![A-Za-z0-9+_=-])[A-Za-z0-9+_-]{32,}(?![A-Za-z0-9+_=-])/g },
]

export function findSecret(text) {
  const value = String(text ?? '')
  if (!value) return null
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0
    const match = re.exec(value)
    if (match) return { kind, match: match[0] }
  }
  return null
}

export function redactSecrets(text, replacement = '<redacted>') {
  let value = String(text ?? '')
  for (const { re } of SECRET_PATTERNS) {
    re.lastIndex = 0
    value = value.replace(re, replacement)
  }
  return value
}

export function validateMemoryText(text, { maxChars = 240 }: any = {}) {
  const value = String(text ?? '').trim()
  if (!value) {
    return {
      ok: false,
      reason: 'empty',
      hint: '写一条以后还用得上的具体事实，例如"构建用 node test/verify.js"；空文本存不进记忆',
    }
  }
  if (/[\r\n]/.test(value)) {
    return { ok: false, reason: 'multiline', hint: '一条记忆只写一行；多行内容请拆成多条分别写入' }
  }
  if (value.length > maxChars) {
    return {
      ok: false,
      reason: 'too-long',
      hint: `单条记忆不超过 ${maxChars} 字符，请压成一句可执行的结论`,
    }
  }
  const secret = findSecret(value)
  if (secret) {
    return {
      ok: false,
      reason: 'secret',
      hint: `检测到疑似凭据（${secret.kind}）：记忆会进系统提示、缓存和报告，不能写密钥；改成引用环境变量名或配置项名`,
    }
  }
  return { ok: true, text: value }
}
