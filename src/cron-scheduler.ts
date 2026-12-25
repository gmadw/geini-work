
// 进程内定时任务调度器：给长期在线的宿主（本机 web、TUI、交互式 REPL）用。
// 与 `geini cron daemon` 共用 runDueJobs：锁文件保证同一任务不会被两个进程同时执行。
import { latestActivityAt, resolveJobCwd, runDueJobs } from './cron.ts'

export const DEFAULT_CRON_POLL_MS = 30_000
// 启动后稍等再跑第一轮：宿主还在初始化，短命的测试服务也不会在启动瞬间触发任务。
const INITIAL_DELAY_MS = 1_000

export function describeCronResult(result) {
  if (result.aborted) return '已中止（宿主关闭）'
  if (result.ok) return result.queued ? `${result.output ?? 'ok'}（补跑）` : (result.output ?? 'ok')
  if (result.queued === 'busy') return '正在运行，已入队等待补跑'
  if (result.skipped === 'queue_expired') return '排队的补跑已过期，跳过'
  return `失败：${result.error ?? '未知错误'}`
}

export function startCronScheduler({
  run,
  cwd,
  intervalMs = DEFAULT_CRON_POLL_MS,
  initialDelayMs = INITIAL_DELAY_MS,
  log = text => process.stdout.write(text),
  onResults = null,
  signal = null,
}: any) {
  const period = Math.max(5, Math.floor(Number(intervalMs) || DEFAULT_CRON_POLL_MS))
  const firstDelay = Math.max(0, Number(initialDelayMs) || 0)
  let stopped = false
  let busy = false
  let timer = null
  let lastError = null
  const aborted = () => Boolean(signal?.aborted)

  async function tick() {
    if (stopped || busy || aborted()) return []
    busy = true
    try {
      const results = await runDueJobs({
        run,
        // 空闲任务按各自工作区的会话文件算“安静多久”，默认回退到宿主工作区。
        lastActivityAt: async job => {
          const jobCwd = await resolveJobCwd(job, { fallbackCwd: cwd })
          return latestActivityAt(jobCwd)
        },
        signal,
      })
      if (typeof onResults === 'function') onResults(results)
      else for (const result of results) log(`[cron ${result.id}] ${describeCronResult(result)}\n`)
      lastError = null
      return results
    } catch (error) {
      if (aborted()) return []
      // 同一个错误只报一次：cron.json 写坏时每轮都刷屏会盖掉真正要看的信息。
      const message = error?.message ?? String(error)
      if (message !== lastError) {
        lastError = message
        log(`[cron] 调度失败：${message}\n`)
      }
      return []
    } finally {
      busy = false
    }
  }

  function scheduleNext(delay) {
    if (stopped || aborted()) return
    timer = setTimeout(async () => {
      await tick()
      scheduleNext(period)
    }, delay)
    // 不因为调度器自己拖住进程退出：宿主的事件循环还在时调度照常运行。
    timer.unref?.()
  }

  const onAbort = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = null
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  scheduleNext(firstDelay)

  return {
    tick,
    intervalMs: period,
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      signal?.removeEventListener('abort', onAbort)
    },
  }
}
