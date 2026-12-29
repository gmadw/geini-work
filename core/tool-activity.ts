// 工具调用活动（入参摘要、失败计数、重复用户提示与待验证写入）的纯逻辑：
// 平台无关、不碰 node:* 与 IO，供 Agent.runTool / send 与测试直接复用。

export function summarizeInput(name, input: any = {}) {
  if (name === 'Bash') return ` ${input.command ?? ''}`.slice(0, 120)
  if (name === 'Task') return ` ${input.description ?? ''}`.slice(0, 100)
  if (input.file_path) return ` ${input.file_path}`
  if (input.pattern) return ` ${input.pattern}`
  if (name === 'Skill') return ` ${input.name ?? ''}`
  if (name.startsWith('mcp__')) return ` ${name} ${input.name ?? ''}`.trimEnd()
  if (name === 'EnterWorktree') return ` ${input.name ?? ''}`
  if (name === 'TodoWrite') return ` (${input.todos?.length ?? 0} items)`
  if (name === 'AskUserQuestion') return ` ${input.header || (input.question ?? '')}`.slice(0, 80)
  return ''
}

// 失败身份与工件轨迹共用：Bash 忽略仅用于展示的 description（换描述不应绕过也不应混同命令），
// 保留 command/shell/timeout 这些真正影响执行结果的参数；其它工具按完整入参区分。
export function toolFailureKey(name, input: any = {}) {
  if (name === 'Bash') {
    return `Bash\0${JSON.stringify({ command: input?.command ?? '', shell: input?.shell ?? 'auto', timeout: input?.timeout ?? null })}`
  }
  return `${name}\0${JSON.stringify(input ?? {})}`
}

// 成功调用清掉自己的失败计数；Write/Edit 成功意味着磁盘上的脚本/依赖已变，旧的 Bash 失败结论失效。
// repeated_failure 拦截本身不是新的执行失败，不再累加，避免提示里的次数无限膨胀。
export function updateTurnFailures(failures, { name, input, ok, blockedBy }: any) {
  if (!(failures instanceof Map)) return
  const key = toolFailureKey(name, input)
  if (ok) {
    failures.delete(key)
    if (name === 'Write' || name === 'Edit') {
      for (const item of [...failures.keys()]) if (item.startsWith('Bash\0')) failures.delete(item)
    }
    return
  }
  if (blockedBy === 'repeated_failure' || blockedBy === 'aborted') return
  failures.set(key, (failures.get(key) ?? 0) + 1)
}

// 上一轮在模型产出任何 assistant 消息前就失败时，会话末尾会留着一条未应答的用户原话。
// 用户随后原样重发同一句话：复用末尾已有的那条 user 消息，避免每次重试都多叠一条相同 user。
export function hasUnansweredDuplicateUser(messages = [], content = '') {
  const target = String(content ?? '').trim()
  if (!target) return false
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (!message || message.role !== 'user' || Array.isArray(message.content)) break
    const text = String(message.content ?? '').trim()
    if (!text || text.startsWith('[harness]') || message.meta?.kind === 'harness') continue
    if (text === target) return true
  }
  return false
}

// 完成闸门只关心收尾时仍留在磁盘上的 Write/Edit 产物：临时脚本写入时确认落盘、收尾时已删除，
// 就没有“遗留改动待验证”的对象。tracked=false（写入后本机就没落盘，如测试桩/远端虚拟执行）保守沿用原逻辑。
export function pendingWriteEvidence(writePaths, exists) {
  let writes = 0
  let lastWriteSeq = 0
  for (const [file, value] of writePaths ?? []) {
    const seq = value && typeof value === 'object' ? value.seq : value
    const tracked = value && typeof value === 'object' ? value.tracked !== false : true
    let present = true
    if (tracked) {
      try {
        present = exists(file) === true
      } catch {
        // exists 回调异常时不把文件当成已删除，避免漏掉真实待验证改动。
        present = true
      }
    }
    if (present) {
      writes += 1
      lastWriteSeq = Math.max(lastWriteSeq, Number(seq) || 0)
    }
  }
  return { writes, lastWriteSeq }
}
