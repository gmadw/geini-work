// 助理模式的命令行入口：geini assistant / geini -ast / geini --assistant。
// 交互走现有 TUI/REPL 宿主（只是把 Agent 换成 Router），-p 走一次性执行。

import readline from 'node:readline'
import { Agent } from './agent.ts'
import { Session } from './session.ts'
import {
  UNATTENDED_UNSAFE_MODES,
  assertModeForHost,
  parseUnattendedGrant,
  formatUnattendedNotice,
} from './permissions.ts'
import { createRuntime, shutdownRuntime } from './runtime.ts'
import { isInteractiveHost } from './host-tty.ts'
import { enterAssistant, runAssistantTurn } from './assistant.ts'
import { runRepl } from './repl.ts'
import { runTui } from './tui.ts'
import { COLORS } from './tui-render.ts'

// 一次性执行不接提问能力：非交互输入下必须立刻按"无人可问"收尾，绝不能挂起等输入。
function askOnce(question) {
  if (!isInteractiveHost()) {
    process.stdout.write(`${question} > (non-interactive input: denied)\n`)
    return Promise.resolve('n')
  }
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.question(`${COLORS.permission}${question}${COLORS.reset} > `, answer => {
      rl.close()
      resolve(answer)
    })
  })
}

async function runOnce({ config, cwd, runtime, prompt, resume, allowUnattended, attachments }) {
  const interactive = isInteractiveHost()
  const unattendedGrant = parseUnattendedGrant(allowUnattended ?? [])
  const mode = assertModeForHost(config.permissionMode ?? 'default', {
    interactive,
    host: 'geini assistant -p',
    allow: unattendedGrant,
  })
  if (!interactive && UNATTENDED_UNSAFE_MODES.includes(mode)) {
    process.stderr.write(
      `${formatUnattendedNotice({ host: 'geini assistant -p', mode, source: '--allow-unattended' })}\n`,
    )
  }
  const agent = new Agent({
    config,
    cwd,
    session: resume ? new Session(cwd, { id: resume }) : new Session(cwd),
    runtime,
    mode,
    unattended: !interactive,
    unattendedGrant,
    output: text => process.stdout.write(text + '\n'),
    rawOutput: text => process.stdout.write(text),
    ask: askOnce,
  })
  await agent.init()
  const media = attachments?.length
    ? await (await import('./media.ts')).mediaReferencesFromPaths(attachments, cwd)
    : []
  if (resume) agent.restoreMessages(await Session.resumeMessages(cwd, resume))
  await enterAssistant(agent)
  await runAssistantTurn(agent, prompt, { media })
  return 0
}

export async function runAssistantCommand({ opts, buildConfig }) {
  const config = await buildConfig(opts)
  // assistant 子命令里 --global 复用 memory 的全局旗标位，但只在本进程配置对象上生效，不落盘。
  if (opts.global) config.assistantGlobal = true
  if (opts.assistantSupervise) config.assistantSupervise = true
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const runtime = await createRuntime({
    cwd,
    enableMcp: !opts.noMcp,
    enablePlugins: !opts.noPlugins,
  })

  try {
    if (opts.print) {
      return await runOnce({
        config,
        cwd,
        runtime,
        prompt: opts.print,
        resume: opts.resume,
        allowUnattended: opts.allowUnattended,
        attachments: opts.attachments,
      })
    }
    const role = 'router'
    if (config.tui && isInteractiveHost()) {
      return await runTui({
        config,
        cwd,
        runtime,
        resumeSessionId: opts.resume,
        fullscreen: opts.fullscreen === true,
        role,
      })
    }
    return await runRepl({ config, cwd, runtime, resumeSessionId: opts.resume, role })
  } finally {
    await shutdownRuntime(runtime)
  }
}
