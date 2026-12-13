// TUI 侧适配：把 mermaid 源码渲染成字符行，按宽度裁切并缓存。

import { mermaidAscii } from '../mermaid/index.js'
import { fitTuiText } from '../text/width.js'

const CACHE_MAX = 64
const cache = new Map()

export function tuiDiagram(source, info, width) {
  const key = `${info}\u0000${width}\u0000${source}`
  if (cache.has(key)) return cache.get(key)
  let result = null
  try {
    result = mermaidAscii(source, info, { width })
  } catch {
    // 图画不出来时退回围栏代码块：语法千变万化，不能因为一张图失败就吞掉内容。
    result = null
  }
  const value = result ? { label: result.label, rows: result.rows.map(row => fitTuiText(row, width)) } : null
  if (cache.size >= CACHE_MAX) cache.clear()
  cache.set(key, value)
  return value
}