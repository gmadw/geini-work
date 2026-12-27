// 顶栏右侧两组折叠工具：设置（ACP / 模型设置）与助理（助理 / 全权代理）。
// 折叠只改 DOM 属性与类名：权限模式、助理状态仍由 app.ts 维护，这里只管开合与无障碍属性。

export function createHeadClusters({ onOpen = () => {}, onClose = () => {} }: any = {}) {
  const groups = [...(document.querySelectorAll('.head-cluster') as any)].map((group: any) => {
    const toggle = group.querySelector('.head-cluster-toggle')
    const tray: any = group.querySelector('.head-cluster-tray')
    if (!toggle || !tray) return null

    function close() {
      if (group.dataset.open !== 'true') return false
      group.dataset.open = 'false'
      toggle.setAttribute('aria-expanded', 'false')
      tray.hidden = true
      onClose(group)
      return true
    }

    function open() {
      for (const other of groups) {
        if (other && other.group !== group) other.close()
      }
      if (group.dataset.open === 'true') return
      group.dataset.open = 'true'
      toggle.setAttribute('aria-expanded', 'true')
      tray.hidden = false
      onOpen(group)
    }

    group.dataset.open = 'false'
    tray.hidden = true
    toggle.addEventListener('click', () => {
      if (group.dataset.open === 'true') close()
      else open()
    })
    // 焦点移到组外就收起；点到卡片空白处时 relatedTarget 为空，不算离开。
    tray.addEventListener('focusout', (event: any) => {
      if (!event.relatedTarget || group.contains(event.relatedTarget)) return
      close()
    })

    return { group, toggle, tray, close, open }
  }).filter(Boolean)

  function closeAll() {
    for (const cluster of groups) cluster.close()
  }

  function closeOpen() {
    let closed = false
    for (const cluster of groups) {
      if (cluster.close()) closed = true
    }
    return closed
  }

  document.addEventListener('mousedown', (event: any) => {
    if (event.target.closest?.('.head-cluster')) return
    closeAll()
  })

  return {
    groups,
    closeAll,
    closeOpen,
    isOpen: id => groups.some(cluster => cluster.group.id === id && cluster.group.dataset.open === 'true'),
  }
}