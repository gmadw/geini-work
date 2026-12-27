// REPL 的 Ctrl+C 中断与 Agent 重建协作。
// 约束背景：
// 1. Agent.abort() 对实例是永久的（aborted 恒为 true），中断后下一轮发言必须换一个新 Agent；
// 2. readline 的 rl.question 挂起时，内部 _questionCallback 会截走下一次回车而不触发主 'line' 监听，
//    所以取消挂起提问时必须把内部回调卸掉，让后续输入回到 REPL 主输入队列。
import { Agent } from './agent.ts'
import { COLORS } from './tui-render.ts'
import { t } from '../core/i18n.ts'
import { assertModeForHost } from './permissions.ts'

function clearReadlineQuestion(rl) {
  if (!rl) return
  // 兼容 Node 内部私有 symbol；找不到时也不影响外层 Promise 按取消值收尾。
  const qSym = Object.getOwnPropertySymbols(rl).find(sym => String(sym) === 'Symbol(_questionCallback)')
  if (qSym && Object.prototype.hasOwnProperty.call(rl, qSym)) {
    try {
      delete rl[qSym]
    } catch {
      // 非可配置属性时放弃内部清理；下一次 rl.question 会覆盖回调。
    }
  }
}

export function createReplInterrupter({ interactive, getRl, getAgent, output }) {
  const pending: Set<{ cancel: () => void }> = new Set()

  const runQuestion = (prompt, cancelValue) => {
    const rl = getRl()
    if (!rl || rl.closed) return Promise.resolve(cancelValue)
    return new Promise(resolve => {
      let settled = false
      const entry = {
        cancel: () => {},
      }
      const finish = value => {
        if (settled) return
        settled = true
        pending.delete(entry)
        resolve(value)
      }
      entry.cancel = () => {
        clearReadlineQuestion(rl)
        finish(cancelValue)
      }
      pending.add(entry)
      rl.question(prompt, answer => finish(answer))
    })
  }

  return {
    ask(question) {
      if (!interactive) {
        output(`${question} > (non-interactive input: denied)`)
        return Promise.resolve('n')
      }
      return runQuestion(`${COLORS.permission}${question}${COLORS.reset} > `, 'n')
    },
    // 选择列表 / AskUserQuestion 文本输入取消时返回空行，parseReplChoice 与 choose 都按取消处理。
    lineQuestion(prompt) {
      return runQuestion(prompt, '')
    },
    attach(rl) {
      rl.on('SIGINT', () => {
        const agent = getAgent?.()
        if (pending.size || (agent && agent.turnActive)) {
          const hadQuestion = pending.size > 0
          for (const entry of [...pending]) entry.cancel()
          if (agent && !agent.aborted && (agent.turnActive || hadQuestion)) agent.abort()
          output(t('已中断当前轮（已输入内容与上下文保留），可继续输入。'))
          try {
            if (!rl.closed) rl.prompt(true)
          } catch {
            // 取消瞬间用户已关闭终端时忽略提示符重绘。
          }
          return
        }
        rl.close()
      })
    },
  }
}

// 重建被取消过的 REPL Agent：沿用同一会话、模式与回调，把已产生的上下文迁回新实例。
export async function respawnReplAgent(previous, { runtime, output }) {
  // 重建仍属同一 REPL 宿主：按原实例的授权范围重新过模式闸门，绝不借中断重建扩大权限。
  const mode = assertModeForHost(previous.mode, {
    interactive: previous.unattended !== true,
    host: 'geini REPL',
    allow: previous.unattendedGrant ?? [],
  })
  const fresh = new Agent({
    config: previous.config,
    cwd: previous.cwd,
    session: previous.session,
    runtime: runtime ?? undefined,
    output,
    rawOutput: text => process.stdout.write(text),
    mode,
    unattended: previous.unattended === true,
    ask: previous.ask,
    askChoice: previous.askChoice,
    subDirs: previous.subDirs,
  })
  await fresh.init()
  // 同一会话的中断续聊而非跨会话 /resume：直接迁移内存上下文，避免 restoreMessages 的 resumed 标记
  // 在下一次 send 触发「跨会话续跑复述」门（否则下一轮会被要求先复述目标才能收尾）。
  fresh.messages = [...previous.messages]
  fresh.goal = previous.goal
  fresh.goalObject = previous.goalObject
  fresh.goalRestatedAt = previous.goalRestatedAt
  return fresh
}
