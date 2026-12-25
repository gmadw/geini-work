// 零依赖的 SVG → PNG：浏览器自带 Image 解码 SVG，canvas.toBlob 编码 PNG，不引入任何库。
// 只在浏览器可用；Node/测试环境需要注入 Image 与 canvas 桩（见 test/fixtures/dom-stub.mjs）。

const MAX_SIDE = 8192

export function svgSize(svg) {
  const text = String(svg ?? '')
  const width = /\bwidth="([\d.]+)"/.exec(text)
  const height = /\bheight="([\d.]+)"/.exec(text)
  return {
    width: Math.max(1, Number(width?.[1]) || 720),
    height: Math.max(1, Number(height?.[1]) || 480),
  }
}

export function svgName(label) {
  const name = String(label ?? '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return `${name || 'diagram'}.svg`
}

export function pngName(label) {
  const name = String(label ?? '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return `${name || 'diagram'}.png`
}

export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', name)
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadSvg(name, svg) {
  downloadBlob(name, new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
}

export function svgToPngBlob(svg, options: any = {}) {
  const size = options.size ?? svgSize(svg)
  const background = options.background ?? '#ffffff'
  const maxScale = options.scale ?? 2
  // 超宽图不能把 canvas 撑爆：按最长边折回缩放，最多 2 倍。
  const scale = Math.max(0.25, Math.min(maxScale, MAX_SIDE / Math.max(size.width, size.height, 1)))

  return new Promise((resolve, reject) => {
    if (typeof Image !== 'function' || typeof document === 'undefined') {
      reject(new Error('当前环境不支持 PNG 导出'))
      return
    }
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    const image = new Image()
    const cleanup = () => URL.revokeObjectURL(url)

    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(size.width * scale)
        canvas.height = Math.round(size.height * scale)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('canvas 2d 不可用')
        context.fillStyle = background
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.scale(scale, scale)
        context.drawImage(image, 0, 0, size.width, size.height)
        canvas.toBlob(blob => {
          cleanup()
          if (blob) resolve(blob)
          else reject(new Error('PNG 编码失败'))
        }, 'image/png')
      } catch (error) {
        cleanup()
        reject(error)
      }
    }
    image.onerror = () => {
      cleanup()
      reject(new Error('SVG 解码失败'))
    }
    image.src = url
  })
}