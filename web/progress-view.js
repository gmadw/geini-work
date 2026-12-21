// 产出栏里的「待办与实时进度」区：把服务端进度快照画成标题计数、进度条、状态行和待办列表。
// 单独成文件既是为了让 panel.js 不超出行数上限，也是为了把这块 UI 的输入输出收在一处：
// createProgressView({ els }) 只认 DOM 元素和快照，不碰网络、不碰会话状态。
import { countTodos, isStalledAt, todoProgress } from '/core/progress.js'

const TICK_MS = 5_000

function elapsedText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`
}

function markOf(status) {
  if (status === 'completed') return '✓'
  if (status === 'in_progress') return '·'
  return ''
}

function labelOf(todo) {
  return todo.status === 'in_progress' ? todo.activeForm || todo.content : todo.content
}

function ariaOf(todo) {
  const state = todo.status === 'completed' ? '已完成' : todo.status === 'in_progress' ? '进行中' : '待办'
  return `${state}：${todo.content}`
}

export function createProgressView({ els }) {
  const state = { snapshot: null, stamp: null, ticker: null, turn: 0 }

  // 卡住判定与服务端共用同一份纯函数：浏览器每 5 秒要重算，不能另写一套。
  const stalled = (snapshot, now) => (snapshot ? isStalledAt(snapshot, now) : false)

  function statusLine(snapshot, now) {
    if (!snapshot || (!snapshot.startedAt && !(snapshot.todos ?? []).length)) return '空闲'
    // 清单还在、但这一轮已经收工：报「已结束」会让人以为计划也做完了。
    if (!snapshot.live && !snapshot.startedAt) return '空闲'
    // 等确认时安静是正常的，不能报卡住；这里要给的是人能判断的下一步。
    if (snapshot.awaiting) return '等你确认'
    if (stalled(snapshot, now)) return '可能卡住了：很久没有新动作'
    const running = snapshot.running?.name
    if (running) return `正在执行 ${running}`
    if (snapshot.todos?.some(todo => todo.status === 'in_progress')) return '思考下一步'
    // 这一轮还在跑、手上又没有动作：模型在组织下一步，报「已结束」会让人以为任务停了。
    if (snapshot.live) return '正在思考'
    if (snapshot.failures) return `已结束 · ${snapshot.failures} 次报错`
    return '已结束'
  }

  // 只重画变化的部分：心跳每 5 秒来一次，重建整张列表会丢滚动位置和焦点。
  function paintTodos() {
    const todos = state.snapshot?.todos ?? []
    const done = todos.filter(todo => todo.status === 'completed').length
    els.todoCount.textContent = `${done}/${todos.length}`
    const signature = todos.map(todo => `${todo.status}:${todo.content}`).join('\n')
    if (signature === state.stamp) return
    state.stamp = signature
    els.todoList.replaceChildren()
    if (!todos.length) {
      const empty = document.createElement('li')
      empty.className = 'panel-empty'
      empty.textContent = '暂无待办：任务开始后会在这里列出步骤与进度。'
      els.todoList.append(empty)
      return
    }
    for (const todo of todos) {
      const item = document.createElement('li')
      item.className = `todo-row is-${todo.status}`
      const mark = document.createElement('span')
      mark.className = 'todo-mark'
      mark.textContent = markOf(todo.status)
      const label = document.createElement('span')
      label.className = 'todo-text'
      label.textContent = labelOf(todo)
      item.append(mark, label)
      item.title = todo.content
      item.setAttribute('aria-label', ariaOf(todo))
      els.todoList.append(item)
    }
  }

  function paint() {
    const snapshot = state.snapshot
    const now = Date.now()
    const percent = Number(snapshot?.percent) || 0
    const isStalled = stalled(snapshot, now)
    els.taskFill.style.width = `${percent}%`
    els.taskBar.setAttribute('aria-valuenow', String(percent))
    els.taskBar.classList.toggle('is-stalled', isStalled)
    els.taskElapsed.textContent = snapshot?.startedAt ? elapsedText(now - snapshot.startedAt) : ''
    els.taskStatus.textContent = statusLine(snapshot, now)
    els.taskStatus.classList.toggle('is-stalled', isStalled)
    els.tasks.classList.toggle('is-idle', !snapshot?.startedAt && !(snapshot?.todos ?? []).length)
    paintTodos()
  }

  // 帧可能乱序（断线重连后重放），seq 回退的快照直接丢弃。
  // seq 是每一轮自己的计数器，换一轮就从头开始；不按轮换基线的话，新一轮的帧会被
  // 当成回退帧全部丢掉，界面上只剩上一轮的结尾，待办清单要等这轮结束才出现。
  function set(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return
    const turn = Number(snapshot.turn) || 0
    if (turn !== state.turn) {
      state.turn = turn
      state.snapshot = null
    } else if (state.snapshot && Number(snapshot.seq) < Number(state.snapshot.seq)) return
    state.snapshot = snapshot
    paint()
  }

  // 空闲时也要画清单：待办落盘在会话旁边，任务收工、刷新页面、甚至重启服务之后都还在。
  // 这里只给清单，不给计时与状态行——没有在跑的一轮，就别假装它还在跑。
  function setPlan(todos) {
    const list = Array.isArray(todos) ? todos : []
    if (!list.length) {
      reset()
      return
    }
    state.turn = 0
    state.snapshot = {
      seq: 0,
      turn: 0,
      startedAt: 0,
      live: false,
      awaiting: false,
      failures: 0,
      running: null,
      todos: list,
      counts: countTodos(list),
      percent: todoProgress(list),
    }
    paint()
  }

  // 本地心跳只刷新时长和卡住提示，不碰服务端状态。
  function start() {
    if (state.ticker) return
    state.ticker = setInterval(paint, TICK_MS)
  }

  function reset() {
    state.snapshot = null
    state.stamp = null
    paint()
  }

  return { set, setPlan, reset, paint, start }
}
