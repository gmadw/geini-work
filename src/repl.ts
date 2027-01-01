
import readline from 'node:readline'
import { Agent } from './agent.ts'
import { detectSystemLanguage } from './config.ts'
import { applyAdvisorOption } from './advisor.ts'
import { MODE_HELP, MODES, assertModeForHost } from './permissions.ts'
import { applyHostModeChange } from './agent/mode-control.ts'
import { isInteractiveHost } from './host-tty.ts'
import { Session } from './session.ts'
import { enterAssistant, sendTurn, setAssistantAutonomy, toggleAssistant } from './assistant.ts'
import { argumentChoices, commandList, commandPrompt, formatCommandHelp, parseCommand, resolveArgument } from './commands.ts'
import { handleSubDirsCommand } from './subdirs-command.ts'
import { loadWorkspaceSubDirs } from './workspace-roots.ts'
import { COLORS, displayWidth, fitTuiText } from './tui-render.ts'
import { OTHER_OPTION } from '../core/question.ts'
import { checkDirectory, resolveDirectory } from './workdir.ts'
import { conversationText, lastAssistantText, transcriptText } from './transcript.ts'
import { buildReport } from './ledger.ts'
import { branchSuffix, runBranchCommand } from './repl-branch.ts'
import { readAloud } from './repl-voice.ts'
import { startInteractiveCron } from './cron-host.ts'
import { goalSummary } from '../core/goal.ts'
import { getLanguage, parseLanguage, setLanguage, t } from '../core/i18n.ts'
import { createReplInterrupter, respawnReplAgent } from './repl-interrupt.ts'
import { cdBaseDirectory, enterUnassignedSession, refreshAssistantAfterCd, unassignedAssistantHint, workspaceDisplayLabel } from './unassigned-session.ts'

const PROMPT = '\n\x1b[1m>\x1b[0m '

const BANNER = (config, mode, runtime) => {
  const counts = []
  const extensions = runtime?.extensions
  if (extensions?.listMcp) {
    const skillTotal = extensions.catalog?.size ?? 0
    if (skillTotal) counts.push(t('{n} 个技能', { n: `${extensions.skills.size}/${skillTotal}` }))
    const serverTotal = extensions.listMcp().length
    if (serverTotal) counts.push(t('{n} 个 MCP', { n: `${extensions.mcp.clients.length}/${serverTotal}` }))
    if (counts.length) counts.push(t('默认关闭'))
  } else {
    if (runtime?.skills?.size) counts.push(t('{n} 个技能', { n: runtime.skills.size }))
    if (runtime?.mcp?.clients?.length) counts.push(t('{n} 个 MCP', { n: runtime.mcp.clients.length }))
  }
  if (runtime?.plugins?.length) counts.push(t('{n} 个插件', { n: runtime.plugins.length }))
  const suffix = counts.length ? ` · ${counts.join(' · ')}` : ''
  return `\x1b[1mgeini\x1b[0m ${config.model} · ${t('模式 {mode}', { mode })} · ${config.mock ? 'mock' : config.baseUrl}${suffix}\n${t('输入 /help 查看命令，/exit 退出。')}\n`
}

// 纯渲染：把归一化后的提问变成要打印的几行，宿主只负责写出去，方便单独测。
export function replQuestionLines(question) {
  const options = Array.isArray(question?.options) ? question.options : []
  const header = question?.header || t('需要你决定')
  const lines = [`${COLORS.accent}${header}${COLORS.reset}`, String(question?.question ?? '')]
  for (const option of options) {
    const mark = option.recommended ? ` ${COLORS.ok}${t('推荐')}${COLORS.reset}` : ''
    lines.push(`  ${option.index}) ${option.label}${mark}`)
    // 描述另起一行：标签和取舍挤在同一行时，用户往往只看标签就选了。
    if (option.description) lines.push(`     ${COLORS.dim}${option.description}${COLORS.reset}`)
  }
  lines.push(`  ${t(OTHER_OPTION.label)}`)
  return lines
}

// 纯映射：纯数字选选项、空行取消、其余文字当自定义答案。
// 越界数字也按自定义答案收：用户写 9 更可能是在纠正题目，而不是想选一个不存在的选项。
export function parseReplChoice(question, line) {
  const options = Array.isArray(question?.options) ? question.options : []
  const text = String(line ?? '').trim()
  if (!text) return { kind: 'cancelled' }
  if (/^\d+$/.test(text)) {
    const option = options.find(item => item.index === Number(text))
    if (option) return { kind: 'option', index: option.index }
  }
  return { kind: 'other', text }
}

// 宿主能力：非 TTY（管道、CI）必须立刻返回不可用，绝不能挂起等一行永远不会来的输入。
export function createReplAskChoice({ interactive, output, readLine }) {
  return async question => {
    if (!interactive) {
      output(t('当前无人可问（非交互输入）：请自行决定最合理的方案，并在最终答复里写明所选方案与理由。'))
      return { kind: 'unavailable', reason: 'non_interactive' }
    }
    const options = Array.isArray(question?.options) ? question.options : []
    for (const line of replQuestionLines(question)) output(line)
    const hint = t('输入 1-{count} 选择选项，直接写文字就是自定义答案，直接回车取消 > ', { count: options.length })
    return parseReplChoice(question, await readLine(hint))
  }
}

export async function runRepl({ config, cwd, runtime, initialPrompt, resumeSessionId, role, advisor }: any) {
  setLanguage(config.language ?? detectSystemLanguage())
  let rl
  try {
    const { configForWorkspace } = await import('./workspace-model.ts')
    config = await configForWorkspace(config, cwd)
  } catch {
    // 工作区模型记忆读不出来时回退到全局配置：启动不能因为一条偏好记录失败。
  }
  const session = resumeSessionId ? new Session(cwd, { id: resumeSessionId }) : new Session(cwd)
  const output = text => process.stdout.write(text.endsWith('\n') ? text : text + '\n')
  const interactive = isInteractiveHost()
  // REPL 在管道 / CI / systemd 里就是无人值守宿主：配置里的高权限模式必须在这里被拦下，
  // 否则 bypassPermissions 会变成"没人看着的任意命令执行"，账本还记成有人值守。
  const mode = assertModeForHost(config.permissionMode ?? 'default', {
    interactive,
    host: 'geini REPL',
    allow: [],
  })

  const interrupter = createReplInterrupter({ interactive, getRl: () => rl, getAgent: () => agent, output })
  let agent = new Agent({
    config,
    cwd,
    session,
    runtime,
    output,
    rawOutput: text => process.stdout.write(text),
    mode,
    unattended: !interactive,
    ask: interrupter.ask,
    askChoice: createReplAskChoice({
      interactive,
      output,
      // rl 在 Agent 构造之后才建好，但提问只可能发生在 agent.send 期间，那时它已经存在。
      readLine: prompt => interrupter.lineQuestion(prompt),
    }),
  })

  await agent.init()
  await applyAdvisorOption(agent, advisor)
  if (role === 'router') await enterAssistant(agent)
  if (resumeSessionId) {
    agent.restoreMessages(await Session.resumeMessages(cwd, resumeSessionId))
  }

  rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  interrupter.attach(rl)
  process.stdout.write(BANNER(config, agent.mode, runtime))

  let closed = false
  let chain = Promise.resolve()
  // 自动续跑期间用户又敲了一条：这条输入必须优先，不能让目标循环把 20 轮跑完才轮到人。
  let queuedInputs = 0
  let resolveDone
  const done = new Promise(resolve => {
    resolveDone = resolve
  })

  rl.setPrompt(PROMPT)

  const nextPrompt = () => {
    if (!closed && interactive) rl.prompt()
  }

  // 交互式 REPL 开着时也充当定时任务宿主：到点的任务在后台用独立 Agent 执行，摘要打到终端。
  // 非交互（管道 / CI）不启动调度，避免无人看着的进程替用户跑任务。
  const cron = interactive
    ? startInteractiveCron({
        cwd,
        getConfig: () => config,
        getRuntime: () => runtime,
        notify: text => {
          if (closed) return
          output(`\n${text}`)
          rl.prompt(true)
        },
      })
    : null

  const choose = async (title, items, current) => {
    const list = items ?? []
    if (!interactive || list.length === 0) {
      output(t('{title} 可选：{options}', { title, options: list.map(item => item.value).join(', ') }))
      return null
    }
    output(`${title}:`)
    for (const [index, item] of list.entries()) {
      const mark = item.value === current ? ' *' : ''
      output(`  ${index + 1}) ${item.label}${mark}${item.description ? `  ${item.description}` : ''}`)
    }
    const answer: any = await interrupter.lineQuestion(current
      ? t('选择 1-{count}（直接回车保留 {current}） > ', { count: list.length, current })
      : t('选择 1-{count} > ', { count: list.length }))
    const text = answer.trim()
    if (!text) return null
    const byValue = list.find(item => item.value.toLowerCase() === text.toLowerCase())
    if (byValue) return byValue.value
    const index = Number(text)
    return Number.isInteger(index) && index >= 1 && index <= list.length ? list[index - 1].value : null
  }

  const runLine = async input => {
    if (input.startsWith('/')) {
      // /cd 与 /resume 会换掉 agent.session；后续 /why、/copy 等命令不能继续读启动时的旧会话。
      await handleReplCommand(input, {
        agent,
        session: agent.session ?? session,
        config,
        rl,
        output,
        runtime,
        choose,
        insertInput: text => {
          try {
            rl?.write?.(text)
          } catch {
            output(text)
          }
        },
      })
      return
    }
    try {
      if (agent.aborted) agent = await respawnReplAgent(agent, { runtime, output })
      await sendTurn(agent, input, {
        hostName: 'repl',
        canContinue: () => queuedInputs === 0,
      })
      if (config.voice?.autoRead) void readAloud(config, lastAssistantText(agent), output)
    } catch (error) {
      if (!agent.aborted) output(`\x1b[31m${t('错误：{error}', { error: error.message })}\x1b[0m`)
    }
  }

  const enqueue = input => {
    // 运行中的普通发言优先走"下一步"：用户是在补充或纠正当前任务，不是在开新任务。
    // 插不进去（这一轮正在收尾）就退回排队，消息不丢，也不用让用户记住两种语法。
    if (!input.startsWith('/') && agent.turnActive && agent.interject(input)) {
      output(t('已插话：下一次模型请求前送达，不打断当前请求'))
      nextPrompt()
      return
    }
    queuedInputs += 1
    chain = chain
      .then(() => {
        // 当前这条开始执行后，它不再算“排队中的新输入”；后面的才是。
        queuedInputs = Math.max(0, queuedInputs - 1)
        return runLine(input)
      })
      .catch(error => {
        output(`\x1b[31m${t('错误：{error}', { error: error.message })}\x1b[0m`)
      })
      .then(nextPrompt)
  }

  rl.on('line', line => {
    const input = line.trim()
    if (!input) {
      nextPrompt()
      return
    }
    enqueue(input)
  })

  rl.on('close', () => {
    closed = true
    cron?.stop()
    chain.then(() => resolveDone(0))
  })

  if (initialPrompt) {
    enqueue(initialPrompt)
  } else {
    nextPrompt()
  }

  return done
}

export async function handleReplCommand(input, { agent, session, config, rl, output, runtime, choose, onResume, onWorkspaceSwitch, readText, applyConfig, insertInput, pasteImage }: any) {
  const { name, arg } = parseCommand(input)

  switch (name) {
    case 'exit':
    case 'quit':
      output(t('会话已保存：{id}', { id: agent.session?.id ?? session.id }))
      rl.close()
      return true

    case 'help':
      output(formatCommandHelp(commandList(runtime)))
      output(t('权限模式：{list}', { list: MODES.map(mode => `${mode} (${t(MODE_HELP[mode] ?? '')})`).join(' · ') }))
      return false

    case 'lang': {
      const wanted = String(arg ?? '').trim()
      if (!wanted) {
        const label = getLanguage() === 'en' ? 'English' : '中文'
        output(t('当前界面语言：{lang} · 用法：/lang zh|en', { lang: label }))
        return false
      }
      const next = parseLanguage(wanted)
      if (!next) {
        output(t('未知语言：{value} · 用法：/lang zh|en', { value: wanted }))
        return false
      }
      setLanguage(next)
      if (config && typeof config === 'object') config.language = next
      if (agent?.config && typeof agent.config === 'object') agent.config.language = next
      try {
        const { saveConfig } = await import('./config.ts')
        await saveConfig({ language: next })
      } catch (error) {
        output(t('切换语言失败：{error}', { error: error.message }))
        return false
      }
      output(t(next === 'en' ? '界面语言已切换为 English。' : '界面语言已切换为中文。'))
      return false
    }

    case 'mode': {
      let value = arg
      if (!value) {
        const choices = argumentChoices('mode')
        const picked = choose ? await choose(t('权限模式'), choices, agent.mode) : null
        if (!picked) {
          output(t('模式未变（{mode}）。可选：{choices}', { mode: agent.mode, choices: MODES.join(', ') }))
          return false
        }
        value = picked
      }
      const mode = resolveArgument('mode', value)
      if (!MODES.includes(mode)) {
        output(t('模式必须是以下之一：{modes}', { modes: MODES.join(', ') }))
        return false
      }
      try {
        applyHostModeChange(agent, mode)
      } catch (error) {
        output(error.message)
        return false
      }
      output(t('模式已设置为 {mode}（{help}）', { mode, help: t(MODE_HELP[mode] ?? '') }))
      return false
    }

    // 分步登记一条模型：协议 → 端点 → 密钥（掩码）→ 模型 ID → 显示名称。
    // readText 由宿主提供：TUI 走 state/按键归约，REPL 目前没有安全的掩码输入通道。
    case 'model': {
      if (typeof readText !== 'function') {
        output(
          t('分步添加模型需要交互式 TUI：请在 TUI 里输入 /model，或打开 geini web 的「模型设置」→「添加模型」。'),
        )
        return false
      }
      const { addModelInteractive } = await import('./model-commands.ts')
      await addModelInteractive({ choose, readText, output })
      return false
    }

    case 'models': {
      const { switchModelInteractive } = await import('./model-commands.ts')
      const result = await switchModelInteractive({ choose, output, config, applyConfig })
      // REPL 的 Agent 复用同一个 config 对象，客户端缓存了旧端点/密钥，必须重建；
      // TUI 通过 applyConfig 换新配置并让标签下一轮重建 Agent，不需要在这里动当前实例。
      if (result?.changed && typeof applyConfig !== 'function') {
        agent?.reloadClient?.()
        // 只有真实会话才写工作区偏好：调用方传的轻量 agent stub 不该产生磁盘状态。
        if (agent?.session?.file) {
          try {
            const { rememberWorkspaceModel } = await import('./workspace-model.ts')
            await rememberWorkspaceModel(agent.cwd ?? process.cwd(), config)
          } catch (error) {
            output(t('模型已切换，但记录工作区默认模型失败：{error}', { error: error.message }))
          }
        }
      }
      return false
    }

    case 'copy': {
      const { copyToClipboard } = await import('./clipboard.ts')
      const text = arg === 'last' ? lastAssistantText(agent) : conversationText(agent)
      if (!text) {
        output(t('暂无可复制内容'))
        return false
      }
      const result: any = await copyToClipboard(text)
      output(result.ok ? t('已复制 {n} 个字符到剪贴板（{command}）', { n: text.length, command: result.command }) : t('复制失败：{error}', { error: result.reason }))
      return false
    }

    // /paste：把剪贴板里的图片附到下一条消息（TUI 输入坞显示待发送摘要）。
    case 'paste': {
      if (typeof pasteImage === 'function') await pasteImage()
      else output(t('当前输入方式不支持粘贴图片：请在 TUI 中按 Ctrl+V，或在 Web 输入框直接粘贴。'))
      return false
    }

    // /mic [秒数]：录一段麦克风音频交给语音识别，结果填进输入框等用户确认后再发送。
    case 'mic': {
      const { recordAndTranscribe, voiceStatus, voiceMissingText } = await import('./voice.ts')
      const status = voiceStatus(config)
      if (!status.asrReady) {
        const missing = status.missing.filter(key => key !== 'ttsModel' && key !== 'ttsVoice')
        output(t('语音识别未配置（缺少：{missing}）。请到「模型设置 → 语音」或 config.json 的 voice 字段补全。', { missing: voiceMissingText({ missing }) }))
        return false
      }
      const asked = Number(String(arg ?? '').trim())
      const seconds = Number.isFinite(asked) && asked >= 1 ? Math.min(60, Math.round(asked)) : status.recordSeconds
      output(t('● 录音中… {seconds} 秒后自动结束，请开始说话', { seconds }))
      try {
        const result = await recordAndTranscribe({ config, seconds })
        const text = String(result?.text ?? '').replace(/\s+/g, ' ').trim()
        if (!text) {
          output(t('没有识别到文字'))
          return false
        }
        if (typeof insertInput === 'function') {
          insertInput(text)
          output(t('✓ 已识别并填入输入框：{text}\n按 Enter 发送，或继续编辑。', { text }))
        } else {
          output(t('✓ 识别结果：{text}', { text }))
        }
      } catch (error) {
        output(t('录音/识别失败：{error}', { error: error.message }))
      }
      return false
    }

    // /read [on|off]：开关自动朗读（持久化到 voice.autoRead）。
    case 'read': {
      const { voiceStatus, voiceMissingText, stopPlayback } = await import('./voice.ts')
      const status = voiceStatus(config)
      const verb = String(arg ?? '').trim().toLowerCase()
      const state = () => {
        const line = status.ttsReady
          ? `${status.ttsModel}（${status.provider} · ${status.ttsVoice}）`
          : t('未配置（缺少：{missing}）', { missing: voiceMissingText({ missing: status.missing.filter(key => !['asrModel'].includes(key)) }) })
        return t('自动朗读：{state} · 语音合成：{model}', { state: status.autoRead ? t('开启') : t('关闭'), model: line })
      }
      if (!verb) {
        output(`${state()}\n${t('用法：/read on|off')}`)
        return false
      }
      if (!['on', 'off'].includes(verb)) {
        output(t('用法：/read on|off'))
        return false
      }
      const enabled = verb === 'on'
      const { mergeVoiceConfig } = await import('../core/voice.ts')
      const next = mergeVoiceConfig(config.voice, { autoRead: enabled })
      config.voice = next
      if (agent?.config) agent.config.voice = next
      try {
        const { saveConfig } = await import('./config.ts')
        await saveConfig({ voice: next })
      } catch (error) {
        output(t('自动朗读已{state}，但写入配置失败：{error}', { state: enabled ? t('开启') : t('关闭'), error: error.message }))
        return false
      }
      if (!enabled) {
        stopPlayback()
        output(t('自动朗读已关闭。'))
        return false
      }
      const ttsMissing = status.missing.filter(key => ['baseUrl', 'apiKey', 'ttsModel', 'ttsVoice'].includes(key))
      if (ttsMissing.length) {
        output(t('自动朗读已开启，但语音合成尚未配置（缺少：{missing}）；补全配置后新回复才会出声。', { missing: voiceMissingText({ missing: ttsMissing }) }))
        return false
      }
      output(t('自动朗读已开启：每条新回复结束后会用 TTS 朗读（/read off 关闭）。'))
      return false
    }

    case 'goal': {
      const action = String(arg ?? '').trim().toLowerCase()
      if (!action) {
        output(agent.goalObject ? goalSummary(agent.goalObject) : t('(无目标)'))
        return false
      }
      if (action === 'resume') {
        if (typeof agent.resumeGoal !== 'function') {
          output(t('当前会话不支持目标恢复'))
          return false
        }
        const result = await agent.resumeGoal({ reason: 'host_command' })
        if (result.changed) {
          const hint = result.goal?.status === 'active' && result.goal?.maxTurns > 0 && result.goal.turns >= result.goal.maxTurns
            ? t('（预算计数保留；如果仍受限，用 /goal clear 后重建目标）')
            : ''
          output(t('已恢复目标：{goal}{hint}', { goal: goalSummary(result.goal), hint }))
        } else if (result.reason === 'missing') {
          output(t('(无目标)'))
        } else {
          output(t('未恢复目标（当前状态 {reason}）', { reason: result.reason }))
        }
        return false
      }
      if (action === 'clear') {
        if (typeof agent.clearGoal !== 'function') {
          output(t('当前会话不支持目标清理'))
          return false
        }
        const result = await agent.clearGoal({ source: 'host_command' })
        output(result.cleared
          ? t('已清理目标（原状态 {previous}），可以重新创建', { previous: result.previous?.status ?? 'unknown' })
          : t('(无目标)'))
        return false
      }
      output(t('用法：/goal [resume|clear]'))
      return false
    }

    case 'todos': {
      const list = agent.ctx.todos ?? []
      output(list.length === 0 ? t('(无待办)') : list.map(t => `[${t.status}] ${t.content}`).join('\n'))
      return false
    }

    case 'compact': {
      const result = await agent.maybeCompact({ force: true })
      output(
        result.compacted
          ? t('已压缩：约 {before} → {after} tokens（摘要了 {removed} 条消息）', { before: result.before, after: result.after, removed: result.removed })
          : t('无需压缩（约 {n} tokens）', { n: result.before ?? 0 }),
      )
      return false
    }

    case 'review':
    case 'commit': {
      const prompt = commandPrompt(name, arg)
      if (!prompt) {
        output(t('未知命令：/{name}', { name }))
        return false
      }
      await agent.send(prompt)
      return false
    }

    case 'why':
    case 'replay': {
      const wanted = arg.trim()
      const turn = /^\d+$/.test(wanted) ? Number(wanted) : null
      try {
        const report = await buildReport({
          cwd: agent.cwd,
          id: session.id,
          file: session.file,
          turn,
          format: name === 'replay' ? 'replay' : 'why',
        })
        output(report.text.trimEnd())
      } catch (error) {
        output(`\x1b[31m${t('错误：{error}', { error: error.message })}\x1b[0m`)
      }
      return false
    }

    case 'cd': {
      if (!arg) {
        const suffix = agent.ctx.worktree ? ` (${t('worktree {name}', { name: agent.ctx.worktree.name })})` : ''
        output(t('工作目录：{cwd}{suffix}', { cwd: workspaceDisplayLabel(agent.cwd), suffix }) + await branchSuffix(agent.cwd))
        return false
      }
      let dir
      try {
        dir = resolveDirectory(cdBaseDirectory(agent.cwd), arg)
      } catch (error) {
        output(t('切换目录失败：{error}', { error: error.message }))
        return false
      }
      const problem = await checkDirectory(dir)
      if (problem) {
        output(t('切换目录失败：{error}', { error: problem }))
        return false
      }
      if (dir === agent.cwd) {
        output(t('工作目录未变：{dir}', { dir }))
        return false
      }
      const previous = agent.cwd
      try {
        await agent.switchWorkspace(dir)
      } catch (error) {
        output(t('切换目录失败：{error}', { error: error.message }))
        return false
      }
      await refreshAssistantAfterCd(agent, previous)
      // 工作区模型记忆：离开前先记住旧工作区当前用的模型，进入新工作区再取回
      // 它上次用的模型。记忆失败不能回滚目录切换，只提示并保留当前模型。
      let applied = null
      let modelNote = ''
      const liveConfig = config ?? agent.config ?? {}
      try {
        const { rememberWorkspaceModel, workspaceModelFor } = await import('./workspace-model.ts')
        await rememberWorkspaceModel(previous, liveConfig)
        const found = await workspaceModelFor(dir, liveConfig)
        if (found) {
          Object.assign(liveConfig, found.patch)
          agent.config = liveConfig
          agent.reloadClient?.()
          applied = found.entry
          modelNote = t('模型：{name}（{provider} · {model}）', { name: found.entry.name, provider: found.entry.provider, model: found.entry.model })
        } else {
          await rememberWorkspaceModel(dir, liveConfig)
        }
      } catch (error) {
        modelNote = t('模型记忆：{error}', { error: error.message })
      }
      if (typeof onWorkspaceSwitch === 'function') {
        await onWorkspaceSwitch({ from: previous, to: dir, session: agent.session, model: applied })
      }
      output(t('工作目录：{cwd}', { cwd: dir }) + (agent.subDirs?.length ? ` · ${t('子目录 {count}', { count: agent.subDirs.length })}` : ''))
      output(t('新会话：{id}（{dir}）', { id: agent.session.id, dir: agent.session.dir }))
      if (modelNote) output(modelNote)
      return false
    }

    case 'branch':
      return runBranchCommand(arg, agent.cwd, output)

    case 'worktree': {
      const { createWorktree, removeWorktree } = await import('./worktree.ts')
      if (arg === 'exit') {
        if (!agent.ctx.worktree) {
          output(t('当前没有活动 worktree'))
          return false
        }
        const active = agent.ctx.worktree
        await removeWorktree({ cwd: active.root, name: active.name })
        await agent.ctx.setCwd(active.root)
        agent.ctx.worktree = null
        output(t('已离开 worktree，工作目录：{root}', { root: active.root }))
        return false
      }
      if (arg) {
        const worktree = await createWorktree({ cwd: agent.cwd, name: arg })
        if (!agent.ctx.worktreeRoot) agent.ctx.worktreeRoot = worktree.root
        agent.ctx.worktree = worktree
        await agent.ctx.setCwd(worktree.path)
        output(t('已进入 {path}（分支 {branch}）', { path: worktree.path, branch: worktree.branch }))
        return false
      }
      const suffix = agent.ctx.worktree ? ` (${t('worktree {name}', { name: agent.ctx.worktree.name })})` : ''
      output(t('工作目录：{cwd}', { cwd: agent.cwd }) + suffix)
      return false
    }

    case 'skills': {
      const registry = runtime?.extensions
      const words = arg.split(/\s+/).filter(Boolean)
      const verb = words[0]?.toLowerCase()
      const operand = words.slice(1).join(' ')

      if (verb === 'on' || verb === 'off') {
        if (!registry?.enableSkill) {
          output(t('/skills {verb} 需要扩展注册表（当前运行时不可用）。', { verb }))
          return false
        }
        if (!operand) {
          output(t('用法：/skills {verb} <名称|all>', { verb }))
          return false
        }
        try {
          if (verb === 'on') {
            const skill = await registry.enableSkill(operand, { selected: true })
            output(t('技能 {name} 已启用。', { name: skill.name }))
          } else if (operand.toLowerCase() === 'all') {
            const names = [...registry.skills.keys()]
            for (const name of names) registry.disableSkill(name)
            output(names.length ? t('已禁用 {n} 个技能。', { n: names.length }) : t('(没有已启用的技能)'))
          } else {
            const skill = registry.disableSkill(operand)
            output(t('技能 {name} 已禁用。', { name: skill.name }))
          }
        } catch (error) {
          output(error.message)
        }
        return false
      }

      const entries = registry?.listSkills
        ? await registry.listSkills({ describe: true, userVisibleOnly: true })
        : [...(runtime?.skills?.values() ?? [])]
      if (entries.length === 0) {
        output(t('(无技能)'))
        return false
      }
      let name = arg
      if (!name) {
        const items = entries.map(entry => ({ value: entry.name, label: entry.name, description: '' }))
        const picked = choose ? await choose(t('技能'), items) : null
        if (!picked) {
          output(
            registry?.listSkills
              ? t('技能（{count} 个，默认关闭）：\n{list}\n用 /skills on|off <名称> 开关。', {
                count: entries.length,
                list: entries.map(entry => `- ${entry.name} [${entry.enabled ? 'on' : 'off'}]`).join('\n'),
              })
              : t('用 /skills <名称> 直接加载技能。'),
          )
          return false
        }
        name = picked
      }
      name = resolveArgument('skills', name, runtime)
      const known = registry?.resolveSkill ? registry.resolveSkill(name) : runtime.skills.has(name)
      if (!known) {
        output(t('未知技能「{name}」。用 /skills 从 {count} 个技能中选择。', { name, count: entries.length }))
        return false
      }
      let canonical = name
      if (registry?.enableSkill) {
        try {
          canonical = (await registry.enableSkill(name, { selected: true })).name
        } catch (error) {
          output(error.message)
          return false
        }
      }
      const { loadSkillOutputForUser } = await import('./skills.ts')
      const body = await loadSkillOutputForUser(runtime.skills.size > 0 ? runtime.skills : registry.skills, canonical)
      output(t('技能 {name} 已加载：\n{body}', { name: canonical, body }))
      return false
    }

    case 'memory': {
      const sub = arg.trim().toLowerCase()
      if (sub === 'review') {
        const { loadCandidates, reviewCandidates } = await import('./memory-candidates.ts')
        const { renderCandidateList } = await import('../core/insights/render.ts')
        const state = await loadCandidates(agent.cwd)
        const pending = state.candidates.filter(item => item.status === 'pending')
        if (pending.length === 0) {
          output(t('(没有待处理的候选)'))
          return false
        }
        output(renderCandidateList(state).trimEnd())
        let decided = 0
        for (const item of pending) {
          // 非交互时 choose 返回 null：只列清单，不做任何决定。
          const answer = await choose(t('候选 {id}', { id: item.id }), [
            { value: 'accept', label: t('接受并写入记忆') },
            { value: 'reject', label: t('拒绝并停止注入') },
            { value: 'skip', label: t('先跳过') },
          ], null)
          if (answer !== 'accept' && answer !== 'reject') continue
          await reviewCandidates(agent.cwd, answer === 'accept' ? { accept: [item.id] } : { reject: [item.id] })
          output(`${item.id}: ${answer === 'accept' ? t('已写入记忆') : t('已拒绝并停止注入')}`)
          decided += 1
        }
        if (decided) await agent.syncSystem(true)
        return false
      }

      if (sub === 'compress' || sub.startsWith('compress ')) {
        const target = sub.split(/\s+/)[1] || 'project'
        if (!['project', 'global', 'all'].includes(target)) {
          output(t('用法：/memory compress [global|all]，缺省压缩项目记忆'))
          return false
        }
        const { compactMemory } = await import('./memory.ts')
        const format = item => {
          const label = item.scope === 'global' ? t('全局记忆') : t('项目记忆')
          if (item.error) return t('{label}：压缩失败：{error}', { label, error: item.error })
          if (!item.changed) return t('{label}：无需压缩', { label })
          return t('{label}：{before} → {after} 条，备份 {backup}', { label, before: item.before, after: item.after, backup: item.backup })
        }
        try {
          const result: any = await compactMemory(agent.cwd, { scope: target })
          if (target === 'all') result.results.forEach(item => output(format(item)))
          else output(format(result))
        } catch (error) {
          output(t('记忆压缩失败：{error}', { error: error.message }))
        }
        return false
      }

      const { activeEntries, loadProjectMemory, loadGlobalMemory } = await import('./memory.ts')
      // 失效条目不再展示（仍留在文件里，history 可查）
      const project = activeEntries(await loadProjectMemory(agent.cwd))
      const global = activeEntries(await loadGlobalMemory())
      if (project.length === 0 && global.length === 0) {
        output(t('(无记忆条目)'))
        return false
      }
      const render = entries =>
        entries.map((entry, index) => `${index + 1}. ${entry.date ? `[${entry.date}] ` : ''}${entry.text}`)
      output(
        [
          t('项目（{n}）：', { n: project.length }),
          ...render(project),
          t('全局（{n}）：', { n: global.length }),
          ...render(global),
        ].join('\n'),
      )
      return false
    }

    case 'insights': {
      const { buildInsights } = await import('./insights.ts')
      const days = arg.trim() ? Number(arg.trim()) : 14
      if (!Number.isInteger(days) || days <= 0) {
        output(t('用法：/insights [天数]，天数需要正整数，例如 /insights 30'))
        return false
      }
      try {
        const result = await buildInsights({ cwd: agent.cwd, days, propose: true })
        output(result.text.trimEnd())
      } catch (error) {
        output(t('insights 失败：{error}（可以先跑 geini insights 看完整报错）', { error: error.message }))
      }
      return false
    }

    case 'profile': {
      const { regenerateUserProfile, loadUserProfile, userProfilePath } = await import('./user-profile.ts')
      const file = userProfilePath()
      if (arg.trim().toLowerCase() === 'show') {
        const content = await loadUserProfile(file)
        output(content || t('未找到用户画像（{file}）；运行 /profile 生成一份', { file }))
        return false
      }
      const result = await regenerateUserProfile({ cwd: agent.cwd, runtime })
      await agent.syncSystem(true)
      const facts = result.facts
      output(
        [
          t('已生成用户画像：{file}', { file: result.file }),
          t('工具：检测到 {found} 个，缺少 {missing} 个', { found: facts.toolchain.found.length, missing: facts.toolchain.missing.length }),
          t('工作区：{workspaces}，会话：{sessions}', { workspaces: facts.workspaces.length, sessions: facts.totalSessions }),
          t('技能：{skills}，MCP：{mcp}，插件：{plugins}', { skills: facts.geini.skills.length, mcp: facts.geini.servers.length, plugins: facts.geini.plugins.length }),
          result.keptManual ? t('保留了自动区块外的手写内容') : '',
          t('新画像已进入本轮系统提示'),
        ]
          .filter(Boolean)
          .join('\n'),
      )
      return false
    }

    case 'plugins': {
      const plugins = runtime?.plugins ?? []
      output(
        plugins.length === 0
          ? t('(无插件)')
          : plugins.map(p => `- ${p.name}@${p.version}${p.description ? `: ${p.description}` : ''}`).join('\n'),
      )
      return false
    }

    case 'mcp-prompt': {
      const { runMcpPromptCommand } = await import('./mcp-prompt-command.ts')
      await runMcpPromptCommand(runtime?.extensions, arg, { output, choose, insertInput })
      return false
    }

    case 'mcp': {
      const registry = runtime?.extensions
      const words = arg.split(/\s+/).filter(Boolean)
      const verb = words[0]?.toLowerCase()
      const operand = words.slice(1).join(' ')
      if (verb === 'trust') {
        await (await import('./mcp-trust-command.ts')).runMcpTrustCommand(words.slice(1), { registry, output })
        return false
      }

      if (verb === 'on' || verb === 'off') {
        if (!registry?.enableMcp) {
          output(t('/mcp {verb} 需要扩展注册表（当前运行时不可用）。', { verb }))
          return false
        }
        if (!operand) {
          output(t('用法：/mcp {verb} <名称|all>', { verb }))
          return false
        }
        try {
          if (verb === 'on') {
            const result = await registry.enableMcp(operand, { selected: true })
            output(t('MCP {name} 已启用：{n} 个工具', { name: result.name, n: result.tools.length }))
          } else if (operand.toLowerCase() === 'all') {
            const names = [...registry.enabledMcp.keys()]
            for (const name of names) await registry.disableMcp(name)
            output(names.length ? t('已禁用 {n} 个 MCP 服务器。', { n: names.length }) : t('(没有已启用的 MCP 服务器)'))
          } else {
            const result = await registry.disableMcp(operand)
            output(t('MCP {name} 已禁用。', { name: result.name }))
          }
        } catch (error) {
          output(error.message)
        }
        return false
      }

      if (registry?.listMcp) {
        const clients = runtime?.mcp?.clients ?? []
        const errors = runtime?.mcp?.errors ?? []
        const servers = registry.listMcp()
        if (servers.length === 0) {
          output(t('(无 MCP 服务器)'))
          return false
        }
        const describeServer = server => {
          const client = clients.find(item => item.name === server.name)
          if (!client) return t('- {name}: OFF（用 /mcp on {name} 启用）', { name: server.name })
          const lines = [t('- {name}: {n} 个工具', { name: client.name, n: client.tools.length })]
          for (const tool of client.tools) {
            const hint = clipText(tool.description, MCP_TOOL_HINT_WIDTH)
            lines.push(`    mcp__${client.name}__${tool.name}${hint ? `  ${hint}` : ''}`)
          }
          return lines.join('\n')
        }
        const describeAll = () =>
          [
            ...servers.map(describeServer),
            ...errors.map(error => t('- {name}: 失败（{error}）', { name: error.name, error: error.error })),
          ].join('\n')

        let target = arg
        if (!target) {
          const choices = servers.map(server => ({
            value: server.name,
            label: server.name,
            description: server.enabled ? t('{n} 个工具', { n: server.tools.length }) : t('关闭'),
          }))
          choices.push({ value: 'all', label: 'all', description: t('列出全部服务器与工具（all）') })
          const picked = choose ? await choose(t('MCP 服务器'), choices) : null
          if (!picked) {
            output(describeAll())
            return false
          }
          target = picked
        }
        target = resolveArgument('mcp', target, runtime)
        if (target === 'all') {
          output(describeAll())
          return false
        }
        const server = servers.find(item => item.name === target)
        if (!server) {
          output(t('未知 MCP 服务器「{target}」。用 /mcp 从 {count} 个中选择。', { target, count: servers.length }))
          return false
        }
        try {
          const result = await registry.enableMcp(server.name, { selected: true })
          output(t('MCP {name} 已启用：{n} 个工具', { name: result.name, n: result.tools.length }))
        } catch (error) {
          output(error.message)
          return false
        }
        output(describeServer(server))
        return false
      }

      const clients = runtime?.mcp?.clients ?? []
      const errors = runtime?.mcp?.errors ?? []
      const choices = argumentChoices('mcp', runtime) ?? []
      if (choices.length === 0) {
        output(t('(无 MCP 服务器)'))
        return false
      }

      const describeServer = client => {
        const lines = [t('- {name}: {n} 个工具', { name: client.name, n: client.tools.length })]
        for (const tool of client.tools) {
          const hint = clipText(tool.description, MCP_TOOL_HINT_WIDTH)
          lines.push(`    mcp__${client.name}__${tool.name}${hint ? `  ${hint}` : ''}`)
        }
        return lines.join('\n')
      }
      const describeAll = () =>
        [
          ...clients.map(describeServer),
          ...errors.map(error => t('- {name}: 失败（{error}）', { name: error.name, error: error.error })),
        ].join('\n')

      let target = arg
      if (!target) {
        const picked = choose ? await choose(t('MCP 服务器'), choices) : null
        if (!picked) {
          output(describeAll())
          return false
        }
        target = picked
      }
      target = resolveArgument('mcp', target, runtime)

      if (target === 'all') {
        output(describeAll())
        return false
      }
      const client = clients.find(item => item.name === target)
      if (client) {
        output(describeServer(client))
        return false
      }
      const failed = errors.find(item => item.name === target)
      if (failed) {
        output(t('- {name}: 失败（{error}）', { name: failed.name, error: failed.error }))
        return false
      }
      output(t('未知 MCP 服务器「{target}」。用 /mcp 从 {count} 个中选择。', { target, count: clients.length + errors.length }))
      return false
    }

    case 'clear':
      await agent.switchWorkspace(agent.cwd)
      await onWorkspaceSwitch?.({ from: agent.cwd, to: agent.cwd, session: agent.session })
      output(t('对话已清空。'))
      return false

    case 'new': {
      const wanted = arg.trim().toLowerCase()
      if (wanted !== 'unassigned') { output(t('用法：/new unassigned（不指定项目新建助理会话）')); return false }
      const session = await enterUnassignedSession(agent, { onWorkspaceSwitch })
      output(t('已新建未指定项目会话：{id}', { id: session.id }))
      return false
    }

    case 'advisor': {
      const wanted = arg.trim()
      const verb = wanted.split(/\s+/, 1)[0]?.toLowerCase()
      try {
        if (verb === 'on' || verb === 'off') {
          const status = await agent.setAdvisor({ enabled: verb === 'on' })
          if (status.advisorModelKey) {
            const { saveConfig } = await import('./config.ts')
            await saveConfig({ advisorModel: status.modelName, advisorModelKey: status.advisorModelKey })
          }
          output(status.enabled
            ? t('顾问协作已开启：{model}（{provider} · {baseUrl}）。本会话的证据会发送到该端点；顾问只读，不改变工具权限。', {
              model: status.modelName,
              provider: status.provider,
              baseUrl: status.baseUrl,
            })
            : t('顾问协作已关闭；新会话默认也是关闭。'))
          return false
        }
        if (verb === 'model') {
          const { loadModelRegistry } = await import('./model-registry.ts')
          const { saveConfig } = await import('./config.ts')
          const name = wanted.slice(5).trim()
          const registry = await loadModelRegistry()
          if (!name) {
            output(t('当前顾问模型：{model}\n{models}\n用法：/advisor model <登记名称>', {
              model: agent.config.advisorModel || t('(未选择)'),
              models: registry.models.map(item => `  ${item.name} · ${item.model}`).join('\n') || t('(模型登记表为空)'),
            }))
            return false
          }
          const status = await agent.setAdvisor({ enabled: agent.advisorEnabled, model: name })
          await saveConfig({ advisorModel: status.modelName, advisorModelKey: status.advisorModelKey })
          output(t('顾问模型已保存：{name}{hint}', {
            name,
            hint: agent.advisorEnabled ? t('，当前会话继续开启') : t('；协作仍关闭，/advisor on 可开启'),
          }))
          return false
        }
        if (wanted) {
          const result = await agent.consultAdvisor({ question: wanted, phase: 'plan', includeDiff: false }, { direct: true })
          output(t('顾问 {model}：\n{rendered}', { model: result.modelName, rendered: result.rendered }))
          return false
        }
        output(t('顾问协作：{state} · 模型：{model}\n用法：/advisor on|off · /advisor model <登记名称> · /advisor <问题>', {
          state: agent.advisorEnabled ? t('开启') : t('关闭'),
          model: agent.config.advisorModel || t('(未选择)'),
        }))
      } catch (error) {
        output(t('顾问：{error}', { error: error.message }))
      }
      return false
    }

    case 'assistant': {
      const wanted = arg.trim().toLowerCase()
      const locked = unassignedAssistantHint(agent, wanted)
      if (locked) { output(locked); return false }
      if (wanted.startsWith('auto')) {
        if (!['auto on', 'auto off'].includes(wanted)) {
          output(t('用法：/assistant auto on|off（只委托方案选择与安全审查，不提升工具权限）'))
          return false
        }
        try {
          const result = await setAssistantAutonomy(agent, { enabled: wanted === 'auto on' })
          output(result.text)
        } catch (error) {
          output(t('全权代理切换失败：{error}', { error: error.message }))
        }
        return false
      }
      if (wanted && !['on', 'off'].includes(wanted)) {
        output(t('用法：/assistant [on|off|auto on|off]，不带参数就是切换助理模式'))
        return false
      }
      try {
        const result = await toggleAssistant(agent, { on: wanted ? wanted === 'on' : undefined })
        output(result.text)
      } catch (error) {
        output(t('助理模式切换失败：{error}', { error: error.message }))
      }
      return false
    }

    case 'subdirs':
      return handleSubDirsCommand(agent, arg, { output, choose, readText, rl })

    case 'sessions': {
      const files = await Session.list(agent.cwd)
      output(files.length ? files.join('\n') : t('(无会话)'))
      return false
    }

    // 把别的智能体写出的 .jsonl / .md 读进当前对话：只读原文件，注入一条带标记的上下文消息。
    // 与内置 session-recall 服务器共用解析与目录白名单（mcp/_lib/sessions.mjs）。
    case 'session': {
      const source = await import('./recall-source.ts')
      let wanted = arg.trim()
      const fileItem = (item, extra) => ({
        value: item.file ?? item.path,
        label: `${formatSessionTime(item.mtime)}  ${clipTitle(item.first || item.name)}`,
        description: extra,
      })
      try {
        if (!wanted || wanted === 'list') {
          const recent = await source.recentRecall({ limit: 12 })
          if (!recent.length) {
            output(t('没有可读的会话文件。允许的目录：\n{roots}', { roots: source.recallRoots().map(root => `  - ${root}`).join('\n') }))
            return false
          }
          const picked = choose ? await choose(t('会话文件'), recent.map(item => fileItem(item, t('{n} 条消息 · {file}', { n: item.count ?? '?', file: item.file })))) : null
          if (!picked) {
            output(t('可读的会话（/session <路径> 读入上下文）：\n{recent}', {
              recent: recent.map(item => t('  {file}  {n} 条消息', { file: item.file, n: item.count ?? '?' })).join('\n'),
            }))
            return false
          }
          wanted = picked
        }

        // 给的是目录：列出里面的会话文件，再让用户挑一份。
        if (!/\.(jsonl|md)$/i.test(wanted) && !/\.jsonl\.(zstd|zst)$/i.test(wanted)) {
          const listing = await source.browseRecall(wanted)
          if (!listing.files.length) {
            output(t('这个目录没有可读的会话文件（.jsonl / .md / .jsonl.zstd）：{path}', { path: listing.path }))
            return false
          }
          const picked = choose ? await choose(t('会话文件'), listing.files.map(item => fileItem(item, t('{n} 条消息', { n: item.count ?? '?' })))) : null
          if (!picked) {
            output(t('这个目录里的会话（/session <路径> 读入上下文）：\n{files}', {
              files: listing.files.map(item => t('  {file}  {n} 条消息', { file: item.file, n: item.count ?? '?' })).join('\n'),
            }))
            return false
          }
          wanted = picked
        }

        const read = await source.readRecall(wanted)
        await source.injectRecall(agent.messages, agent.session, read)
        let mcp = ''
        try {
          await runtime?.extensions?.enableMcp?.('session-recall')
          mcp = t(' · session-recall 已开启')
        } catch (error) {
          mcp = t(' · session-recall 未开启（{error}）', { error: error.message })
        }
        output(`${source.RECALL_MARKER}${read.file}`)
        output(
          t('{total} 条发言，节选 {shown} 条{omitted}{mcp}', {
            total: read.total,
            shown: read.shown,
            omitted: read.omitted ? t('（省略 {n} 条）', { n: read.omitted }) : '',
            mcp,
          }),
        )
        for (const row of read.preview) output(`  L${row.line} ${row.role}: ${clipText(row.text, 100)}`)
        output(t('已写入本次会话上下文；接下来直接提问即可。'))
      } catch (error) {
        output(`session: ${error.message}`)
      }
      return false
    }

    case 'resume': {
      const summaries = await Session.summaries(agent.cwd)
      let id = arg
      if (!id) {
        if (summaries.length === 0) {
          output(t('(无已保存会话)'))
          return false
        }
        const items = summaries.map(item => ({
          value: item.id,
          label: `${formatSessionTime(item.updatedAt)}  ${clipTitle(item.title)}`,
          description: t('{n} 条消息', { n: item.messages }),
        }))
        const picked = choose ? await choose(t('恢复会话'), items, agent.session?.id) : null
        if (!picked) {
          output(t('已取消恢复。用 /resume <id> 从以下会话中选择：\n{ids}', { ids: summaries.map(item => item.id).join('\n') }))
          return false
        }
        id = picked
      } else if (/^\d+$/.test(id)) {
        const index = Number(id)
        if (summaries.length === 0 || index < 1 || index > summaries.length) {
          output(t('没有编号 #{id} 的会话；/resume 列出 {n} 个会话。', { id, n: summaries.length }))
          return false
        }
        id = summaries[index - 1].id
      }

      let messages
      // 恢复会话以会话记录里的目录为准：会话可能属于别的工作区。
      let target = agent.cwd
      try {
        const found = await Session.findWorkspace(id, { currentCwd: agent.cwd })
        target = found?.workspace ?? agent.cwd
        if (target !== agent.cwd) {
          const problem = await checkDirectory(target)
          if (problem) throw new Error(problem)
        }
        messages = await Session.resumeMessages(target, id)
      } catch (error) {
        output(t('无法恢复 {id}：{error}', { id, error: error.message }))
        return false
      }
      if (messages.length === 0) {
        output(t('会话 {id} 没有消息', { id }))
        return false
      }

      if (target !== agent.cwd) {
        await agent.ctx.setCwd(target)
        await agent.setSubDirs(await loadWorkspaceSubDirs(target))
      }
      agent.session = new Session(target, { id })
      agent.artifactsDir = agent.session.artifactsDir
      agent.ctx.artifactsDir = agent.artifactsDir
      agent.goal = ''
      agent.goalRestatedAt = 0
      agent.restoreMessages(messages)
      if (onResume) onResume(agent.session, messages)
      output(t('已恢复会话 {id}（{n} 条消息）', { id, n: messages.length }))
      if (!onResume) output(transcriptText(messages, { limit: 12 }))
      return false
    }

    default: {
      const command = runtime?.commands?.[name]
      if (command) {
        const { readFile } = await import('node:fs/promises')
        try {
          const text = (await readFile(command.file, 'utf8')).trim()
          await agent.send(arg ? `${text}\n\nArguments: ${arg}` : text)
        } catch (error) {
          output(`\x1b[31m${t('运行 /{name} 失败：{error}', { name, error: error.message })}\x1b[0m`)
        }
        return false
      }
      output(t('未知命令：/{name}', { name }))
      return false
    }
  }
}

export function formatSessionTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '????-??-?? ??:??'
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export const SESSION_TITLE_WIDTH = 40
export const MCP_TOOL_HINT_WIDTH = 80

export function clipText(text, width) {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return ''
  if (displayWidth(flat) <= width) return flat
  return `${fitTuiText(flat, width - 1)}…`
}

export function clipTitle(text) {
  return clipText(text, SESSION_TITLE_WIDTH) || t('(无消息)')
}
