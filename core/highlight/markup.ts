import {
  ATTR_NAME,
  CSS_HEX,
  CSS_IDENT,
  CSS_NUMBER,
  TAG_NAME,
  collector,
  matchAt,
  stringEnd,
} from './core.ts'

const CSS_WORDS = new Set(`
  important media supports keyframes font-face import charset namespace page layer container from to
  and not only screen print
`.split(/\s+/).filter(Boolean))

export function scanCss(text) {
  const { out, emit, flush, plain: writePlain } = collector()
  let index = 0
  let depth = 0

  while (index < text.length) {
    const char = text[index]

    if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2)
      const stop = end === -1 ? text.length : end + 2
      emit('comment', text.slice(index, stop))
      index = stop
      continue
    }

    if (char === '"' || char === "'") {
      const stop = stringEnd(text, index, char, false)
      emit('string', text.slice(index, stop))
      index = stop
      continue
    }

    if (char === '@') {
      const name = matchAt(CSS_IDENT, text, index + 1)
      if (name) {
        emit('keyword', `@${name[0]}`)
        index += name[0].length + 1
        continue
      }
    }

    if (char === '#') {
      const hex = matchAt(CSS_HEX, text, index)
      if (hex) {
        emit('number', hex[0])
        index += hex[0].length
        continue
      }
    }

    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(text[index + 1] ?? ''))) {
      const number = matchAt(CSS_NUMBER, text, index)
      if (number) {
        emit('number', number[0])
        index += number[0].length
        continue
      }
    }

    if (/[A-Za-z_-]/.test(char)) {
      const identifier = matchAt(CSS_IDENT, text, index)
      if (identifier) {
        const word = identifier[0]
        // 属性名只在声明块内认；块外的 a:hover 仍是选择器，不该染成属性色。
        const ahead = text.slice(index + word.length, index + word.length + 20)
        if (depth > 0 && /^[ \t]*:/.test(ahead)) emit('attr', word)
        else if (CSS_WORDS.has(word.toLowerCase())) emit('keyword', word)
        else writePlain(word)
        index += word.length
        continue
      }
    }

    if (char === '{') depth += 1
    else if (char === '}') depth = Math.max(0, depth - 1)
    writePlain(char)
    index += 1
  }

  flush()
  return out
}

export function scanMarkup(text) {
  const { out, emit, flush, plain: writePlain } = collector()

  function tag(start) {
    writePlain('<')
    let index = start + 1
    if (text[index] === '/') {
      writePlain('/')
      index += 1
    }
    const name = matchAt(TAG_NAME, text, index)
    if (name) {
      emit('tag', name[0])
      index += name[0].length
    }
    let expectValue = false
    while (index < text.length) {
      const char = text[index]
      if (char === '>') {
        writePlain(char)
        index += 1
        break
      }
      if (/\s/.test(char) || char === '/') {
        writePlain(char)
        index += 1
        continue
      }
      if (char === '=') {
        writePlain(char)
        index += 1
        expectValue = true
        continue
      }
      if (char === '"' || char === "'") {
        const stop = stringEnd(text, index, char, false)
        emit('string', text.slice(index, stop))
        index = stop
        expectValue = false
        continue
      }
      const attribute = matchAt(ATTR_NAME, text, index)
      if (attribute) {
        emit(expectValue ? 'string' : 'attr', attribute[0])
        index += attribute[0].length
        expectValue = false
        continue
      }
      writePlain(char)
      index += 1
    }
    return index
  }

  let index = 0
  while (index < text.length) {
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      const stop = end === -1 ? text.length : end + 3
      emit('comment', text.slice(index, stop))
      index = stop
      continue
    }
    if (text.startsWith('<![CDATA[', index)) {
      const end = text.indexOf(']]>', index + 9)
      const stop = end === -1 ? text.length : end + 3
      emit('meta', text.slice(index, stop))
      index = stop
      continue
    }
    if (text.startsWith('<!', index) || text.startsWith('<?', index)) {
      const close = text.startsWith('<?', index) ? '?>' : '>'
      const end = text.indexOf(close, index + 2)
      const stop = end === -1 ? text.length : end + close.length
      emit('meta', text.slice(index, stop))
      index = stop
      continue
    }
    if (text[index] === '<' && /[A-Za-z/]/.test(text[index + 1] ?? '')) {
      index = tag(index)
      continue
    }
    writePlain(text[index])
    index += 1
  }

  flush()
  return out
}
