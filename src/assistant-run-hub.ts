// 进程内 RunBoard 注册表：键用 cwd + session.id（而不是 Session 对象引用），
// 因为 Web 切回旧会话时会 new Session(同一个 id)，而后台运行仍在原看板上推进。

import path from 'node:path'
import { RunBoard } from './assistant-run-board.ts'
import { closeWorkerRuntimes } from './assistant-worker-runtime.ts'

const byKey = new Map()
const ephemeralByAgent = new WeakMap()
const ephemeralBoards = new Set<any>()

function boardKey(cwd, sessionId) {
  const resolved = path.resolve(cwd)
  const dir = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  return `${dir}\0${sessionId}`
}

export function boardForSession(cwd, sessionId = '') {
  if (!sessionId) return null
  const key = boardKey(cwd, sessionId)
  let board = byKey.get(key)
  if (!board || board.disposed) {
    const created = new RunBoard({ cwd: path.resolve(cwd), sessionId })
    board = created
    byKey.set(key, created)
    created.onDispose = () => {
      if (byKey.get(key) === created) byKey.delete(key)
    }
  }
  return board
}

export function boardForAgent(agent) {
  if (agent?.session?.id) {
    return boardForSession(agent.session.cwd || agent.cwd, agent.session.id)
  }
  if (!agent) return null
  let board = ephemeralByAgent.get(agent)
  if (!board || board.disposed) {
    board = new RunBoard({ cwd: path.resolve(agent.cwd), sessionId: '' })
    ephemeralByAgent.set(agent, board)
    const created = board
    const ref: any = new WeakRef(created)
    ephemeralBoards.add(ref)
    created.onDispose = () => ephemeralBoards.delete(ref)
  }
  return board
}

// 只读列出本进程内未销毁的看板：供跨会话监督看到其它会话正在跑的实时进度，不改变它们的生命周期。
export function liveRunBoardSnapshots() {
  const seen = new Set()
  const boards = []
  const push = board => {
    if (!board || board.disposed || seen.has(board)) return
    seen.add(board)
    boards.push({ cwd: board.cwd, sessionId: board.sessionId, runs: board.runs, board })
  }
  for (const board of byKey.values()) push(board)
  for (const ref of ephemeralBoards) push(ref.deref())
  return boards
}

export async function closeAllRunBoards() {
  const boards = [...byKey.values()]
  for (const ref of ephemeralBoards) {
    const board = ref.deref()
    if (board) boards.push(board)
  }
  byKey.clear()
  ephemeralBoards.clear()
  await Promise.allSettled(boards.map(board => board.dispose()))
  await closeWorkerRuntimes()
}
