// Web 侧 mermaid 外框：头部标题 + 复制源码 / 导出 SVG，正文挂内联 SVG。
// SVG 由 core/mermaid 生成（与 TUI 共享布局），文字已在生成时转义。

import { TYPE_LABELS, mermaidSvg } from '../core/mermaid/index.ts'
import { LIGHT } from '../core/mermaid/palette.ts'
import { copyButton, pngButton, svgButton } from './block-actions.ts'
import { pngName, svgName } from './raster.ts'

// 流式期间每个 chunk 都会重画整条消息；同一段源码只生成一次 SVG。
const svgCache = new Map()
const sourcesByFrame = new WeakMap()

function themePalette() {
  const read = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const pick = (name, fallback) => read(name) || fallback
  return {
    ...LIGHT,
    paper: pick('--paper', LIGHT.paper),
    ink: pick('--ink', LIGHT.ink),
    ink2: pick('--ink-2', LIGHT.ink2),
    line: pick('--line', LIGHT.line),
    lineStrong: pick('--line-strong', LIGHT.lineStrong),
    accent: pick('--accent', LIGHT.accent),
    accentSoft: pick('--accent-soft', LIGHT.accentSoft),
    warn: pick('--warn', LIGHT.warn),
    font: pick('--ui', LIGHT.font),
  }
}

function paletteKey(palette) {
  return [palette.paper, palette.ink, palette.ink2, palette.line, palette.lineStrong, palette.accent, palette.accentSoft, palette.warn, palette.font].join('|')
}

function svgFor(source, info, palette) {
  // 缓存键必须带配色指纹：切明暗主题后 CSS 变量变了，不能继续返回旧配色 SVG。
  const key = `${info}\u0000${paletteKey(palette)}\u0000${source}`
  if (svgCache.has(key)) return svgCache.get(key)
  const result = mermaidSvg(source, info, { palette, width: 720 })
  if (svgCache.size >= 32) svgCache.clear()
  svgCache.set(key, result)
  return result
}

export function renderMermaid(source, info) {
  const palette = themePalette()
  const result = svgFor(source, info, palette)
  if (!result) return null

  const frame = document.createElement('div')
  frame.className = 'mermaid-frame'
  frame.setAttribute('data-type', result.type)

  const head = document.createElement('div')
  head.className = 'block-head mermaid-head'
  const title = document.createElement('span')
  title.className = 'mermaid-title'
  title.textContent = TYPE_LABELS[result.type] ?? '图表'
  const titleText = title.textContent
  head.append(
    title,
    copyButton(source, { className: 'mermaid-copy' }),
    svgButton(result.svg, svgName(titleText), { className: 'mermaid-export' }),
    pngButton(result.svg, pngName(titleText), { className: 'mermaid-png', background: palette.paper }),
  )

  const wrap = document.createElement('div')
  wrap.className = 'mermaid-scroll'
  const figure = document.createElement('figure')
  figure.className = 'mermaid'
  figure.setAttribute('role', 'img')
  figure.setAttribute('aria-label', `${title.textContent}：由 mermaid 生成`)
  // 测试环境没有 DOMParser：把 SVG 原文留在 data-svg 上，浏览器里再挂真节点。
  figure.setAttribute('data-svg', result.svg)
  if (typeof DOMParser === 'function') {
    try {
      const parsed = new DOMParser().parseFromString(result.svg, 'image/svg+xml')
      if (!parsed.querySelector('parsererror')) {
        figure.append(document.importNode(parsed.documentElement, true))
      }
    } catch {
      // 解析失败就只留 data-svg：图坏了也不该让整段消息渲染不出来。
    }
  }
  wrap.append(figure)
  frame.append(head, wrap)
  sourcesByFrame.set(frame, { source, info })
  return frame
}

// 主题切换后把页面已挂载的 Mermaid 图框整体换新：同步更新内联 SVG、data-svg 与导出 SVG/PNG 按钮。
export function refreshMermaidTheme(root: any = document) {
  for (const old of [...root.querySelectorAll('.mermaid-frame')]) {
    const meta = sourcesByFrame.get(old)
    const parent = old?.parentNode
    if (!meta || !parent) continue
    const children = [...parent.children]
    const index = children.indexOf(old)
    if (index === -1) continue
    const next = renderMermaid(meta.source, meta.info)
    if (!next) continue
    children[index] = next
    parent.replaceChildren(...children)
  }
}