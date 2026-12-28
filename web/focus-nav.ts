// 键盘焦点导航纯助手：aria-modal 弹窗 Tab 首尾回绕 + 列表菜单方向键目标下标计算。
const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

export function modalFocusable(root: any) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter((el: any) => {
    if (!el || el.disabled || el.hidden || el.tabIndex === -1) return false
    if (el.getAttribute?.('aria-hidden') === 'true' || el.getAttribute?.('aria-disabled') === 'true') return false
    if (typeof el.closest === 'function' && el.closest('.hidden, [hidden]')) return false
    const win = el.ownerDocument?.defaultView || (typeof globalThis.getComputedStyle === 'function' ? { getComputedStyle: globalThis.getComputedStyle } : null)
    if (win && typeof win.getComputedStyle === 'function' && el.nodeType === 1) {
      try {
        const cs = win.getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') return false
      } catch {
        // 测试桩或脱离文档节点：保留焦点资格。
      }
    }
    return true
  })
}

// 返回 true 表示已拦截并处理 Tab；false 表示交还浏览器默认移动。
export function trapModalTab(event: any, root: any): boolean {
  if (!event || event.key !== 'Tab' || !root) return false
  const items = modalFocusable(root)
  if (!items.length) {
    event.preventDefault()
    return true
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = event.target || root.ownerDocument?.activeElement
  const inside = typeof root.contains === 'function' && root.contains(active)
  if (event.shiftKey && (active === first || !inside)) {
    event.preventDefault()
    last.focus()
    return true
  }
  if (!event.shiftKey && (active === last || !inside)) {
    event.preventDefault()
    first.focus()
    return true
  }
  return false
}

// 方向键/Home/End 在列表选项间循环移动的目标下标；非导航键返回 -1。
export function nextOptionIndex(current: number, count: number, key: string): number {
  if (!Number.isFinite(count) || count <= 0) return -1
  const idx = Number.isFinite(current) ? current : -1
  if (key === 'ArrowDown') return idx < 0 ? 0 : (idx + 1) % count
  if (key === 'ArrowUp') return idx < 0 ? count - 1 : (idx - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return -1
}
