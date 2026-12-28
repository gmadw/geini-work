// 手机软键盘、地址栏收放改变的是可视视口（visualViewport），布局视口不一定跟着变。
// 把可视视口高度/偏移写成 --app-height / --app-top，让 .shell 始终缩在键盘上方。

export function viewportBox(win) {
  const innerHeight = Math.max(0, Math.round(Number(win?.innerHeight) || 0))
  const viewport = win?.visualViewport
  if (!viewport || !(Number(viewport.height) > 0)) return { height: innerHeight, top: 0 }
  // 双指放大时 visualViewport 只是放大后的局部窗口，不能当成整页高度，否则页面会突然变矮。
  if ((Number(viewport.scale) || 1) > 1.01) return { height: innerHeight, top: 0 }
  return {
    height: Math.max(1, Math.round(Number(viewport.height))),
    top: Math.max(0, Math.round(Number(viewport.offsetTop) || 0)),
  }
}

export function createViewportSync({ win = window, doc = document, onChange }: any = {}) {
  const root = doc?.documentElement
  if (!root) return () => {}
  let pending: any = 0
  const apply = () => {
    pending = 0
    const box = viewportBox(win)
    root.style.setProperty('--app-height', `${box.height}px`)
    if (box.top > 0) root.style.setProperty('--app-top', `${box.top}px`)
    else root.style.removeProperty('--app-top')
    onChange?.(box)
  }
  // 键盘弹出时 resize/scroll 会连续触发几十次，合并到下一帧再改样式，避免反复排版。
  const schedule = () => {
    if (pending) return
    if (typeof win.requestAnimationFrame === 'function') {
      const run = () => {
        pending = 0
        apply()
      }
      pending = win.requestAnimationFrame(run) || 1
    } else {
      pending = setTimeout(() => {
        pending = 0
        apply()
      }, 16) || 1
    }
  }
  win.addEventListener?.('resize', schedule)
  win.addEventListener?.('orientationchange', schedule)
  win.visualViewport?.addEventListener?.('resize', schedule)
  win.visualViewport?.addEventListener?.('scroll', schedule)
  apply()
  return () => {
    win.removeEventListener?.('resize', schedule)
    win.removeEventListener?.('orientationchange', schedule)
    win.visualViewport?.removeEventListener?.('resize', schedule)
    win.visualViewport?.removeEventListener?.('scroll', schedule)
    if (!pending) return
    if (typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(pending)
    else clearTimeout(pending)
    pending = 0
  }
}