// 行尾与 BOM 的纯逻辑：Windows 文件用 CRLF，POSIX 文件用 LF，编辑时必须保留原文件风格。
// 平台无关，不 import node:*；真实文件读写与 UTF-16 解码在 src/text-file.ts。

export function normalizeEol(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n')
}

export function dominantEol(text) {
  const source = String(text ?? '')
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]
    if (ch === '\r') {
      if (source[index + 1] === '\n') {
        crlf += 1
        index += 1
      } else {
        cr += 1
      }
    } else if (ch === '\n') {
      lf += 1
    }
  }
  if (crlf > 0 && crlf >= lf && crlf >= cr) return '\r\n'
  if (cr > lf && cr > crlf) return '\r'
  return '\n'
}

export function applyEol(text, eol = '\n') {
  const target = eol === '\r\n' || eol === '\r' ? eol : '\n'
  return normalizeEol(text).replace(/\n/g, target)
}

function scanEols(original) {
  const chars = []
  const eols = []
  for (let index = 0; index < original.length; index += 1) {
    const ch = original[index]
    if (ch === '\r') {
      if (original[index + 1] === '\n') {
        chars.push('\n')
        eols.push('\r\n')
        index += 1
      } else {
        chars.push('\n')
        eols.push('\r')
      }
    } else if (ch === '\n') {
      chars.push('\n')
      eols.push('\n')
    } else {
      chars.push(ch)
      eols.push('')
    }
  }
  return { text: chars.join(''), eols }
}

function emitRange(text, eols, start, end) {
  let out = ''
  for (let index = start; index < end; index += 1) {
    out += text[index] === '\n' ? (eols[index] || '\n') : text[index]
  }
  return out
}

function eolForReplacement(text, eols, start, end, fallback) {
  for (let index = start; index < end; index += 1) {
    if (text[index] === '\n') return eols[index] || fallback
  }
  for (let index = end; index < text.length; index += 1) {
    if (text[index] === '\n') return eols[index] || fallback
  }
  for (let index = start - 1; index >= 0; index -= 1) {
    if (text[index] === '\n') return eols[index] || fallback
  }
  return fallback
}

function findOccurrences(text, needle, replaceAll) {
  const hits = []
  if (!needle) return hits
  let from = 0
  while (from <= text.length) {
    const at = text.indexOf(needle, from)
    if (at === -1) break
    hits.push([at, at + needle.length])
    from = at + needle.length
    if (!replaceAll) break
  }
  return hits
}

// 在 LF 归一后的文本里匹配 oldStr，写回时保留未匹配区域每一行的原始 EOL；
// 新插入的行使用被替换区域的首个换行风格（单行替换多行则用该行所在行的换行风格）。
export function replacePreservingEol(original, oldStr, newStr, { replaceAll = true }: any = {}) {
  const sourceText = String(original ?? '')
  const { text, eols } = scanEols(sourceText)
  const needle = normalizeEol(oldStr)
  const replacement = normalizeEol(newStr)
  const hits = findOccurrences(text, needle, replaceAll)
  if (hits.length === 0) return { text: sourceText, count: 0 }
  // 统计所有出现次数，供调用方在 replace_all=false 时判断歧义。
  const total = findOccurrences(text, needle, true).length
  const fallback = dominantEol(sourceText)
  let out = ''
  let cursor = 0
  for (const [start, end] of hits) {
    out += emitRange(text, eols, cursor, start)
    const eol = eolForReplacement(text, eols, start, end, fallback)
    out += replacement.replace(/\n/g, eol)
    cursor = end
  }
  out += emitRange(text, eols, cursor, text.length)
  return { text: out, count: total }
}
