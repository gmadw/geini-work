// 主题（浅色/深色）的读取、应用与切换；只依赖传入的按钮节点与浏览器全局对象，便于测试。
export function applyTheme(theme, toggle, { doc = document, win = window }: any = {}) {
  if (theme) doc.documentElement.dataset.theme = theme
  else delete doc.documentElement.dataset.theme
  const effective = theme || (win.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  toggle.setAttribute('aria-label', effective === 'dark' ? '切换到浅色' : '切换到深色')
  toggle.title = toggle.getAttribute('aria-label')
}

export function initTheme(toggle, { doc = document, win = window, storage = localStorage }: any = {}) {
  const preset = doc.documentElement.dataset.theme
  if (preset === 'light' || preset === 'dark') return
  const stored = storage.getItem('geini.theme')
  applyTheme(stored === 'light' || stored === 'dark' ? stored : '', toggle, { doc, win })
}

export function flipTheme(toggle, { doc = document, win = window, storage = localStorage }: any = {}) {
  const current = doc.documentElement.dataset.theme
  const dark = current ? current === 'dark' : win.matchMedia('(prefers-color-scheme: dark)').matches
  const next = dark ? 'light' : 'dark'
  storage.setItem('geini.theme', next)
  applyTheme(next, toggle, { doc, win })
}