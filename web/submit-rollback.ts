// 乐观发送被服务端明确拒绝（HTTP 4xx/5xx）或网络未接通时的输入区回滚。
// 只恢复仍为空的输入框（不覆盖等待期间用户新敲的文字），并撤掉未被服务端接收的乐观气泡。
export function rollbackRejectedSubmit({ inputEl, bubbleNode, rawText = '', resizeInput }: any) {
  if (inputEl && !inputEl.value && rawText) {
    inputEl.value = rawText
    resizeInput?.()
  }
  if (typeof bubbleNode?.remove === 'function') bubbleNode.remove()
}
