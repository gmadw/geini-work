// 图块右上角的动作按钮：复制源码 / 导出 SVG / 导出 PNG。
// 三个按钮共用同一套反馈（已复制、已导出、生成中…），避免两个图框各写一份。

import { copyText } from './clipboard.ts'
import { downloadBlob, downloadSvg, svgToPngBlob } from './raster.ts'

export function actionButton(label, title, className, onClick) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `block-action ${className}`
  button.textContent = label
  button.title = title
  button.setAttribute('aria-label', title)
  button.addEventListener('click', onClick)
  return button
}

function flash(button, label, done, ok) {
  button.textContent = ok ? done : `${done}失败`
  button.classList.toggle('is-done', ok)
  setTimeout(() => {
    button.textContent = label
    button.classList.remove('is-done')
  }, 1400)
}

export function copyButton(source, options: any = {}) {
  const label = options.label ?? '复制源码'
  const button = actionButton(label, options.title ?? '复制 mermaid 源码', options.className ?? 'block-copy', async () => {
    const ok = await copyText(source)
    flash(button, label, ok ? '已复制' : '复制', ok)
  })
  return button
}

export function svgButton(svg, name, options: any = {}) {
  const label = options.label ?? '导出 SVG'
  return actionButton(label, options.title ?? '把这张图存成 SVG 文件', options.className ?? 'block-svg', () => {
    downloadSvg(name, typeof svg === 'function' ? svg() : svg)
  })
}

export function pngButton(svg, name, options: any = {}) {
  const label = options.label ?? '导出 PNG'
  const button = actionButton(label, options.title ?? '把这张图存成 PNG 图片', options.className ?? 'block-png', async () => {
    button.textContent = '生成中…'
    try {
      const source = typeof svg === 'function' ? svg() : svg
      const blob = await svgToPngBlob(source, {
        background: options.background,
        scale: options.scale,
      })
      downloadBlob(name, blob)
      flash(button, label, '已导出', true)
    } catch {
      flash(button, label, '导出', false)
    }
  })
  return button
}
