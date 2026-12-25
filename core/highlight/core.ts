// 语法高亮各扫描器共用的字符串定位与 token 合并。
// 这里只处理原文，不持有 DOM 或文件状态，方便在 test/verify.js 里直接跑。

export const NUMBER = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/y
export const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/y
export const VARIABLE = /\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]*\}|\$[0-9@*#?$!-]/y
export const CSS_IDENT = /[A-Za-z_-][A-Za-z0-9_-]*/y
export const CSS_HEX = /#[0-9a-fA-F]{3,8}(?![0-9A-Za-z_-])/y
export const CSS_NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[A-Za-z%]+)?/y
export const TAG_NAME = /[A-Za-z][A-Za-z0-9:._-]*/y
export const ATTR_NAME = /[^\s=/>"'`]+/y

export function matchAt(pattern, text, index) {
  pattern.lastIndex = index
  return pattern.exec(text)
}

export function coalesce(tokens) {
  const out = []
  for (const token of tokens) {
    if (!token.text) continue
    const last = out[out.length - 1]
    if (last && last.type === token.type) last.text += token.text
    else out.push({ type: token.type, text: token.text })
  }
  return out
}

export function collector() {
  const out = []
  let plain = ''
  const flush = () => {
    if (plain) {
      out.push({ type: 'plain', text: plain })
      plain = ''
    }
  }
  const emit = (type, value) => {
    if (!value) return
    flush()
    out.push({ type, text: value })
  }
  // 逐字符扫描时先攒在缓冲里，最后统一 flush，避免为每个普通字符建一个对象。
  const pushPlain = value => {
    plain += value
  }
  return { out, emit, flush, plain: pushPlain }
}

export function stringEnd(text, start, quote, multiline, escape = '\\') {
  let index = start + quote.length
  while (index < text.length) {
    const char = text[index]
    // cmd 在双引号内不认反斜杠转义，传 null 关闭转义跳读。
    if (escape && char === escape) {
      index += 2
      continue
    }
    if (text.startsWith(quote, index)) return index + quote.length
    // 普通引号遇到换行就收尾，避免一个漏写的引号把后面整篇文件都吞成字符串。
    if (!multiline && (char === '\n' || char === '\r')) return index
    index += 1
  }
  return text.length
}

export function isCall(text, index) {
  let cursor = index
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1
  return text[cursor] === '('
}
