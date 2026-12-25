// 后台 Worker 的权限确认入队：同一运行内串行提问，避免多个并发 Worker 同时打断用户。

function questionText(question) {
  if (typeof question === 'string') return question.slice(0, 500)
  if (question && typeof question === 'object') {
    const label = [question.tool, question.command, question.reason ?? question.message ?? question.description]
      .filter(Boolean).join(' · ')
    return (label || JSON.stringify(question)).slice(0, 500)
  }
  return String(question ?? '').slice(0, 500)
}

function askOnce(board, run, task, signal, state, question) {
  if (signal.aborted || board.disposed) return Promise.resolve('n')
  const id = `boardperm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  task.awaitingPermission = true
  return new Promise(resolve => {
    let settled = false
    const settle = answer => {
      if (settled) return
      settled = true
      board.pendingPermissions.delete(id)
      task.awaitingPermission = false
      task.updatedAt = Date.now()
      signal.removeEventListener('abort', onAbort)
      try {
        board.host?.permissionSettled?.(id)
      } catch {
        // 宿主侧清理失败不影响看板自身的结算。
      }
      board.scheduleEmit()
      resolve(signal.aborted ? 'n' : answer)
    }
    const onAbort = () => settle('n')
    signal.addEventListener('abort', onAbort, { once: true })
    const meta = { id, runId: run.id, taskId: task.id, project: task.project, question: questionText(question), at: Date.now() }
    board.pendingPermissions.set(id, { meta, settle })
    board.emitNow()
    let handled = false
    try {
      handled = board.host?.requestPermission?.({ ...meta, signal, questionRaw: question, settle }) === true
    } catch {
      handled = false
    }
    if (handled) return
    Promise.resolve(state.agent.ask(question)).then(settle, () => settle('n'))
  })
}

export function enqueueBoardAsk(board, run, task, signal, state, question) {
  const previous = board.askChains.get(run.id) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(() => askOnce(board, run, task, signal, state, question))
  board.askChains.set(run.id, next.catch(() => 'n'))
  return next
}
