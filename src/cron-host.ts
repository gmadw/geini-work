
// 交互式宿主（TUI / REPL）内置的定时任务调度：进程开着就在后台跑到期任务。
// 任务的完整输出落在它自己的会话文件里；交互界面只收开始/结束摘要，避免后台输出打乱终端绘制。
import { createCronRunner } from './cron-runner.ts'
import { describeCronResult, startCronScheduler } from './cron-scheduler.ts'

export function startInteractiveCron({
  cwd,
  getConfig,
  getRuntime,
  notify,
  intervalMs,
  initialDelayMs,
}: any) {
  const shutdown = new AbortController()
  const say = text => {
    try {
      notify(text)
    } catch {
      // 宿主已经关闭或重绘失败：通知失败不能影响任务本身的收尾。
    }
  }

  const run = async (prompt, { job }: any = {}) => {
    const label = job?.name || job?.id || '定时任务'
    let sessionId = job?.sessionId ?? null
    const controller = new AbortController()
    const onShutdown = () => controller.abort()
    shutdown.signal.addEventListener('abort', onShutdown, { once: true })
    if (shutdown.signal.aborted) controller.abort()
    // 每个任务单独建一个 runner：onSession 要拿到这次真正使用的会话 id。
    const runner = createCronRunner({
      cwd,
      getConfig,
      getRuntime,
      signal: controller.signal,
      onSession: session => {
        sessionId = session.id
      },
      // 后台任务的正文不往交互终端打；会话文件与 cron.json 的结果摘要才是记录。
      output: () => {},
      rawOutput: () => {},
      errOutput: () => {},
    })
    say(`· 定时任务「${label}」开始执行…`)
    try {
      const result = await runner(prompt, { job })
      say(`· 定时任务「${label}」完成：${result}${sessionId ? `（会话 ${sessionId}）` : ''}`)
      return result
    } catch (error) {
      if (!controller.signal.aborted) {
        say(`· 定时任务「${label}」失败：${error.message}${sessionId ? `（会话 ${sessionId}）` : ''}`)
      }
      throw error
    } finally {
      shutdown.signal.removeEventListener('abort', onShutdown)
    }
  }

  const scheduler = startCronScheduler({
    run,
    cwd,
    intervalMs,
    initialDelayMs,
    signal: shutdown.signal,
    log: text => say(text.trim()),
    // 真正执行过的任务由上面的 run 负责汇报；这里只补报没跑起来的（忙时入队、排队过期、被中止）。
    onResults: results => {
      for (const result of results) {
        if (result.queued === 'busy' || result.skipped || result.aborted) {
          say(`· 定时任务 ${result.id}：${describeCronResult(result)}`)
        }
      }
    },
  })

  return {
    tick: scheduler.tick,
    intervalMs: scheduler.intervalMs,
    stop() {
      scheduler.stop()
      shutdown.abort()
    },
  }
}
