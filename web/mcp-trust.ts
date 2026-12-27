// MCP 只读声明（readOnlyHint）信任开关的 Web 控件：供右栏「添加 MCP」表单与 MCP 列表行复用。
// 独立放在小模块里，不增加既有超限文件 web/panel.ts 的行数负担；样式只用类名，不碰内联样式（CSP style-src self）。
import { showToast } from './view.ts'

export function mcpTrustField() {
  const wrap = document.createElement('div')
  wrap.className = 'ext-field'
  const label = document.createElement('label')
  label.className = 'ext-add-check mcp-trust-field-label'
  label.title = '采信该服务器自报的 readOnlyHint（仅勾选你信任的服务器）'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.name = 'trustReadOnlyHint'
  const text = document.createElement('span')
  text.textContent = '信任只读声明（trustReadOnlyHint）'
  label.append(input, text)
  const note = document.createElement('p')
  note.className = 'ext-add-note mcp-trust-note'
  note.textContent = '仅在你信任该服务器时勾选；外部自报的只读声明默认不采信。'
  wrap.append(label, note)
  return wrap
}

export function mcpTrustButton(server, api, onChanged) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'mcp-trust-btn'
  const applyState = () => {
    const on = server.trustReadOnlyHint === true
    button.setAttribute('aria-pressed', String(on))
    button.title = on
      ? '已采信该服务器的 readOnlyHint（点击关闭信任）'
      : '未采信该服务器的 readOnlyHint（点击开启信任，写入 mcp.json）'
  }
  applyState()
  button.textContent = '只读信任'

  button.addEventListener('click', async event => {
    event.stopPropagation()
    if (button.disabled) return
    button.disabled = true
    try {
      const next = !server.trustReadOnlyHint
      await api('/api/extensions/mcp/trust', {
        method: 'POST',
        body: { name: server.name, trustReadOnlyHint: next },
      })
      server.trustReadOnlyHint = next
      applyState()
      showToast(next ? '已开启只读信任' : '已关闭只读信任')
      if (typeof onChanged === 'function') await onChanged()
    } catch (error) {
      showToast(`切换失败：${error?.message ?? String(error)}`)
    } finally {
      button.disabled = false
    }
  })
  return button
}
