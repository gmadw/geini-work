// mermaid 图共用的文字工具：ASCII 用单元格宽，SVG 用估算像素宽。
// 两种后端都从同一组 measure 取宽高，布局只写一份。

import { charWidth, displayWidth } from '../text/width.ts'

export const FONT_SIZE = 12.5
export const LINE_HEIGHT = 18

export function textPx(text, size = FONT_SIZE) {
  let width = 0
  for (const char of String(text ?? '')) {
    width += charWidth(char) === 2 ? size : size * 0.56
  }
  return width
}

export function cellWidth(text) {
  return displayWidth(text)
}

export function cellClip(text, max) {
  const limit = Math.max(0, Math.floor(max))
  let out = ''
  let used = 0
  for (const char of String(text ?? '')) {
    const size = charWidth(char)
    if (used + size > limit) break
    out += char
    used += size
  }
  return out
}

// XML 1.0 Char 合法区间之外的码点（NUL、控制字符、代理区、非字符）不能进 SVG。
function isXmlChar(code) {
  return code === 0x9 || code === 0xa || code === 0xd
    || (code >= 0x20 && code <= 0xd7ff)
    || (code >= 0xe000 && code <= 0xfffd)
    || (code >= 0x10000 && code <= 0x10ffff)
}

function safeEntityChar(code, raw) {
  return isXmlChar(code) ? String.fromCodePoint(code) : ' '
}

// mermaid 的标签里允许带引号、<br/> 与 HTML 实体；先归一成一行纯文本。
export function cleanLabel(raw) {
  let text = String(raw ?? '').trim()
  if (text.length > 1 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1)
  }
  text = text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-fA-F]+);|&#(\d+);/g, (raw, hex, dec) => safeEntityChar(Number.parseInt(hex ?? dec, hex ? 16 : 10), raw))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
  return text
}

// 去掉 mermaid 的样式后缀：:::class、::icon(...)、linkStyle 等。
export function stripDecorations(raw) {
  return String(raw ?? '')
    .replace(/::icon\([^)]*\)/g, '')
    .replace(/:::[^\s,\]]+/g, '')
    .trim()
}

export function escapeXml(text) {
  let clean = ''
  for (const ch of String(text ?? '')) {
    if (isXmlChar(ch.codePointAt(0))) clean += ch
  }
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// 按宽度折行：先按词切，单个词太长再按字符切。ASCII 与 SVG 共用。
export function wrapText(text, maxWidth, measure) {
  const source = String(text ?? '').trim()
  if (!source) return ['']
  const limit = Math.max(1, maxWidth)
  const lines = []
  let line = ''
  const push = () => {
    if (line) lines.push(line)
    line = ''
  }
  for (const word of source.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate) <= limit) {
      line = candidate
      continue
    }
    if (line) push()
    if (measure(word) <= limit) {
      line = word
      continue
    }
    let chunk = ''
    for (const char of word) {
      if (chunk && measure(chunk + char) > limit) {
        lines.push(chunk)
        chunk = ''
      }
      chunk += char
    }
    line = chunk
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

export const TYPE_LABELS = {
  flowchart: '流程图',
  sequence: '时序图',
  state: '状态图',
  usecase: '用例图',
  class: '类图',
  er: '实体关系图',
  mindmap: '思维导图',
  architecture: '架构图',
  gantt: '甘特图',
  pie: '饼图',
  quadrant: '象限图',
  radar: '雷达图',
  xy: 'XY 图表',
  timeline: '时间线',
  gitgraph: 'Git 图',
  journey: '用户旅程图',
  kanban: '看板',
  sankey: '桑基图',
  venn: '韦恩图',
  requirement: '需求图',
  c4: 'C4 模型图',
  packet: '数据包图',
}