
// 助理（Router）的定时任务工具：把「以后按时间做」登记进 cron.json。
// 它只装在 Router 手上：执行 Agent 拿不到，派发出去只会现在就把事情做一遍，
// 而用户要的是到点自动执行。

import { addJob } from './cron.ts'

const MAX_PROMPT = 20_000

export function createCronTool() {
  return {
    name: 'CronCreate',
    readOnly: false,
    description:
      '登记一条定时任务到 cron.json：到点后由 geini cron daemon 自动执行，登记本身不执行任何东西。' +
      '用户要「以后每天 / 每周 / 每隔一段时间做某件事」时用它，不要用 Route 把任务内容派发给执行 Agent' +
      '（执行 Agent 拿不到这个工具，只会现在就把事情做了）。' +
      '任务按 always allow 无人值守运行，时间与内容要先确认清楚。',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '任务名称，列表里靠它认出这条任务（80 字以内）' },
        schedule: {
          type: 'object',
          description: '触发时间，按本机时钟计算',
          properties: {
            type: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'every', 'at'] },
            time: { type: 'string', description: 'HH:MM；daily / weekly / monthly 必填' },
            weekday: { type: 'number', description: '1 = 周一 … 7 = 周日；weekly 必填' },
            day: { type: 'number', description: '每月第几天（1–31）；monthly 必填' },
            ms: { type: 'number', description: '间隔毫秒数，例如 3600000 = 每小时；every 必填' },
            at: { type: 'string', description: '只触发一次的绝对时间（ISO 8601，必须在未来）；at 必填' },
          },
          required: ['type'],
        },
        prompt: {
          type: 'string',
          description: '到点后要执行的完整指令：执行者没有本次对话的记忆，要写清做什么、在哪做、做到什么程度',
        },
      },
      required: ['name', 'schedule', 'prompt'],
    },
    async run(input, ctx) {
      const name = String(input?.name ?? '').trim()
      if (!name) throw new Error('任务名称不能为空：列表里要靠它认出这条任务')
      const prompt = String(input?.prompt ?? '').trim()
      if (!prompt) throw new Error('任务内容不能为空：写清到点后要做什么')
      if (prompt.length > MAX_PROMPT) throw new Error(`任务内容太长了：控制在 ${MAX_PROMPT} 字以内`)
      const schedule = input?.schedule
      // 不重复的任务落在过去等于立刻触发一次：登记前就拦下，别让用户以为它会等到那天。
      if (schedule?.type === 'at') {
        const at = Date.parse(schedule.at)
        if (!Number.isFinite(at) || at <= Date.now()) {
          throw new Error('不重复的时间必须是未来的一个具体时刻')
        }
      }
      const job: any = await addJob({
        name,
        schedule,
        prompt,
        // 记下登记时的会话工作区：到点运行时不会因为宿主换了启动目录而跑错地方。
        cwd: typeof ctx?.cwd === 'string' ? ctx.cwd : null,
        permissionMode: 'bypassPermissions',
        unattendedApproval: ['bypassPermissions'],
      })
      return [
        `已登记定时任务 ${job.id}「${job.name}」`,
        `触发时间：${JSON.stringify(job.schedule)}`,
        `下一次触发：${new Date(job.nextRun).toLocaleString()}（本机时间）`,
        '无人值守授权：bypassPermissions（只写在这一条任务上；触发时写文件与跑命令不再等人批准）',
        `任务内容：${job.prompt}`,
        '',
        '现在不会执行任何东西，触发由正在运行的 geini（TUI/REPL）、本机 geini web 或 geini cron daemon 负责；',
        '汇报时提醒用户保持其中之一在运行，否则到点不会触发。把任务名、触发时间与下一次触发时间告诉用户即可收尾。',
      ].join('\n')
    },
  }
}
