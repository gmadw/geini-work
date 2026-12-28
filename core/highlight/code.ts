import { IDENT, NUMBER, VARIABLE, collector, isCall, matchAt, stringEnd } from './core.ts'

const words = value => new Set(value.split(/\s+/).filter(Boolean))

const C_WORDS = words(`
  abstract as async await break case catch chan class const continue crate defer default delete do dyn
  else enum extends extern final finally fn for from func go goto if impl implements import in instanceof
  interface let loop map match mod move mut namespace new package private protected pub public range readonly
  ref return select self Self static struct super switch this throw throws trait try type typeof union unsafe
  use using var virtual void volatile where while yield
`)

// 每个语言只描述「注释 / 字符串 / 关键字」三类差异，其余交给同一个扫描器。
const CONFIG = {
  js: {
    lines: ['//'],
    blocks: [['/*', '*/']],
    quotes: ['"', "'", '`'],
    multilineQuotes: ['`'],
    keywords: new Set([...C_WORDS, ...words('debugger export function get of set')]),
    literals: words('true false null undefined NaN Infinity'),
  },
  json: {
    lines: ['//'],
    blocks: [['/*', '*/']],
    quotes: ['"'],
    literals: words('true false null'),
  },
  python: {
    lines: ['#'],
    quotes: ['"""', "'''", '"', "'"],
    multilineQuotes: ['"""', "'''"],
    keywords: words(`
      and as assert async await break class continue def del elif else except finally for from global
      if import in is lambda match case nonlocal not or pass raise return try while with yield
    `),
    literals: words('True False None'),
  },
  shell: {
    lines: [{ marker: '#', spaced: true }],
    quotes: ['"', "'"],
    keywords: words(`
      alias break case continue declare do done elif else esac eval exec exit export fi for function
      if in local readonly return select set shift source test then trap typeset unset until wait while
    `),
    literals: words('true false'),
    variables: true,
  },
  cmd: {
    lines: [
      { marker: '::', lineStart: true },
      { marker: '@rem', lineStart: true, word: true, caseInsensitive: true },
      { marker: 'rem', lineStart: true, word: true, caseInsensitive: true },
    ],
    quotes: ['"'],
    // 批处理的引号内反斜杠不是转义符，否则 "C:\path\" 会把行尾一起吞掉。
    escape: null,
    caseInsensitive: true,
    keywords: words(`
      assoc call cd chdir cls color copy date del dir echo else endlocal errorlevel exist exit for goto if in
      md mkdir move not off on path pause popd pushd rd ren rename rmdir set setlocal shift start time title
      type ver verify vol
    `),
    literals: words('true false'),
    variableStart: '%!',
    variablePattern: /%~[A-Za-z]*[0-9*]|%[0-9*]|%[^%\r\n]+%|![^!\r\n]+!/y,
  },
  yaml: {
    lines: [{ marker: '#', spaced: true }],
    quotes: ['"', "'"],
    literals: words('true false null yes no on off'),
  },
  toml: {
    lines: [{ marker: '#', spaced: true }],
    quotes: ['"', "'"],
    literals: words('true false'),
  },
  sql: {
    lines: ['--'],
    blocks: [['/*', '*/']],
    quotes: ['"', "'", '`'],
    caseInsensitive: true,
    keywords: words(`
      add all alter and any as asc begin between by case check column commit constraint create cross
      database default delete desc distinct drop else end exists foreign from full group having if in
      index inner insert into is join key left like limit not null offset on or order outer primary
      references right rollback select set table then top union unique update values view when where with
    `),
    literals: words('true false null'),
  },
  clike: {
    lines: ['//'],
    blocks: [['/*', '*/']],
    quotes: ['"', "'"],
    keywords: C_WORDS,
    literals: words('true false null nil none undefined NaN Infinity'),
  },
  ruby: {
    lines: ['#'],
    quotes: ['"', "'"],
    keywords: words(`
      alias and begin break case class def defined do else elsif end ensure for if in module next not
      or redo rescue retry return self super then undef unless until when while yield require
      require_relative attr_accessor attr_reader attr_writer private protected public
    `),
    literals: words('true false nil'),
  },
  lua: {
    lines: ['--'],
    blocks: [['--[[', ']]']],
    quotes: ['"', "'"],
    keywords: words('and break do else elseif end for function goto if in local not or repeat return then until while'),
    literals: words('true false nil'),
  },
}

export function codeConfig(language) {
  return CONFIG[language] ?? {}
}

// 只向前检查紧邻空白字符：遇到非空白首字符立即返回，避免 lastIndexOf + slice 在长单行上 O(n^2)。
function hasOnlyIndentBefore(text, index) {
  for (let p = index - 1; p >= 0; p--) {
    const ch = text[p]
    if (ch === '\n' || ch === '\r') return true
    if (ch !== ' ' && ch !== '\t') return false
  }
  return true
}
export function scanCode(text, config) {
  const { out, emit, flush, plain } = collector()
  const lines = (config.lines ?? []).map(entry => (typeof entry === 'string' ? { marker: entry } : entry))
  const quotes = config.quotes ?? []
  const multiline = new Set(config.multilineQuotes ?? [])
  let index = 0

  while (index < text.length) {
    let matched = false

    for (const [open, close] of config.blocks ?? []) {
      if (!text.startsWith(open, index)) continue
      const end = text.indexOf(close, index + open.length)
      const stop = end === -1 ? text.length : end + close.length
      emit('comment', text.slice(index, stop))
      index = stop
      matched = true
      break
    }
    if (matched) continue

    for (const { marker, spaced, lineStart, word, caseInsensitive } of lines) {
      // 批处理的 REM 大小写不敏感，还要求出现在行首并且后面是分隔符。
      if (caseInsensitive) {
        if (text.slice(index, index + marker.length).toLowerCase() !== marker.toLowerCase()) continue
      } else if (!text.startsWith(marker, index)) continue
      if (lineStart && !hasOnlyIndentBefore(text, index)) continue
      if (spaced && index > 0 && !/\s/.test(text[index - 1])) continue
      if (word && /[A-Za-z0-9_]/.test(text[index + marker.length] ?? '')) continue
      let end = text.indexOf('\n', index)
      if (end === -1) end = text.length
      emit('comment', text.slice(index, end))
      index = end
      matched = true
      break
    }
    if (matched) continue

    let quote = ''
    for (const candidate of quotes) {
      if (text.startsWith(candidate, index)) {
        quote = candidate
        break
      }
    }
    if (quote) {
      const stop = stringEnd(text, index, quote, multiline.has(quote), config.escape ?? '\\')
      emit('string', text.slice(index, stop))
      index = stop
      continue
    }

    if (config.variables && text[index] === '$') {
      const variable = matchAt(VARIABLE, text, index)
      if (variable) {
        emit('literal', variable[0])
        index += variable[0].length
        continue
      }
    }
    if (config.variablePattern && config.variableStart?.includes(text[index])) {
      const variable = matchAt(config.variablePattern, text, index)
      if (variable) {
        emit('literal', variable[0])
        index += variable[0].length
        continue
      }
    }

    const char = text[index]
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(text[index + 1] ?? ''))) {
      const number = matchAt(NUMBER, text, index)
      if (number) {
        emit('number', number[0])
        index += number[0].length
        continue
      }
    }

    if (/[A-Za-z_$]/.test(char)) {
      const identifier = matchAt(IDENT, text, index)
      if (identifier) {
        const word = identifier[0]
        const key = config.caseInsensitive ? word.toLowerCase() : word
        let type = 'plain'
        if (config.keywords?.has(key)) type = 'keyword'
        else if (config.literals?.has(key)) type = 'literal'
        else if (isCall(text, index + word.length)) type = 'function'
        if (type === 'plain') plain(word)
        else emit(type, word)
        index += word.length
        continue
      }
    }

    plain(char)
    index += 1
  }

  flush()
  return out
}
