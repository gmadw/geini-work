// `geini memory ...` 命令层（从 cli.ts 抽出，给新子命令腾行数）：只做参数分派与文本输出。
// list/search 只看有效条目；被冲突裁决作废的条目留在文件里，由 history 查看。

import { activeEntries, invalidatedEntries, isEntryInvalid } from '../core/memory.ts'

function isInvalid(entry) {
  return isEntryInvalid(entry, Date.now())
}

function memoryEntryLine(entry, index) {
  return `${index}. ${entry.date ? `[${entry.date}] ` : ''}${entry.text}`
}

function compactMemoryLine(result) {
  const label = result.scope === 'global' ? '全局记忆' : '项目记忆'
  if (result.error) return `${label}：压缩失败：${result.error}`
  const backup = result.changed && result.backup ? result.backup : '无改动'
  return `${label}：${result.before} → ${result.after} 条，备份 ${backup}`
}

function historyLine(entry, index) {
  const when = entry.invalidAt ? `作废于 ${entry.invalidAt}` : '已作废'
  const by = entry.supersededBy ? ` · 被「${entry.supersededBy}」取代` : ' · 无明确取代者（人工裁决作废）'
  return `${index}. ${entry.date ? `[${entry.date}] ` : ''}${entry.text}\n    ${when}${by}`
}

export async function runMemoryCommand(opts, write: any = chunk => process.stdout.write(chunk)) {
  const { compactMemory, loadGlobalMemory, loadProjectMemory, memoryHistory, searchMemory } = await import('./memory.ts')
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const action = opts._[1] ?? 'list'
  const globalOnly = opts.global === true
  const scopes: any[] = globalOnly ? ['global'] : ['project', 'global']
  const loadScope = async (scope, includeInvalid = false) => {
    const raw = scope === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
    return includeInvalid ? raw : activeEntries(raw)
  }

  if (action === 'list') {
    // 序号按原始文件行序编号（与 memory remove 的 index 对得上），已作废的条目跳过不显示。
    const groups: any[] = []
    for (const [label, scope] of (globalOnly ? [['Global', 'global']] : [['Project', 'project'], ['Global', 'global']]) as any[]) {
      const raw = await loadScope(scope, true)
      const active = raw.map((entry, position) => ({ entry, index: position + 1 })).filter(item => !isInvalid(item.entry))
      groups.push([label, active, raw.length - active.length])
    }
    if (groups.every(([, active]) => active.length === 0)) {
      write('(no memory entries)\n')
      return 0
    }
    const lines = []
    for (const [label, active, retired] of groups) {
      lines.push(`${label} (${active.length}):`)
      lines.push(...active.map(item => memoryEntryLine(item.entry, item.index)))
      if (retired > 0) lines.push(`  (${retired} 条已作废条目仍保留在文件中，geini memory history 查看)`)
    }
    write(`${lines.join('\n')}\n`)
    return 0
  }

  if (action === 'history') {
    const rows = []
    for (const scope of scopes) {
      for (const entry of await memoryHistory(cwd, { scope })) rows.push({ scope, ...entry })
    }
    if (opts.json) {
      write(`${JSON.stringify(rows, null, 2)}\n`)
      return 0
    }
    if (rows.length === 0) {
      write('(no invalidated memory entries)\n')
      return 0
    }
    const lines = ['过去为真（已作废、不再注入，但仍留在记忆文件里）：']
    rows.forEach((entry, index) => lines.push(historyLine(entry, index + 1)))
    write(`${lines.join('\n')}\n`)
    return 0
  }

  if (action === 'add') {
    const text = opts._.slice(2).join(' ') || opts.prompt
    if (!text) throw new Error('memory add needs text')
    const { commitMemoryAdd } = await import('./memory-write.ts')
    const scope = globalOnly ? 'global' : 'project'
    // CLI 沿用原有语义（只校验文本格式并追加，不查墓碑/不写 evidence），但落盘放进跨进程事务防丢写。
    const result = await commitMemoryAdd(cwd, text, {
      scope,
      checkForgotten: false,
      checkDuplicate: false,
      recordEvidenceOnAdd: false,
    })
    write(`Added ${result.scope} memory #${result.index}\n`)
    return 0
  }

  if (action === 'remove') {
    const index = opts._[2]
    if (!index) throw new Error('memory remove needs an index')
    // 用户显式删除按原始文件行号算（--history 里看到的序号要对得上），锁内校验序号再删行。
    const { commitMemoryRemove } = await import('./memory-write.ts')
    const { removed } = await commitMemoryRemove(cwd, index, {
      scope: globalOnly ? 'global' : 'project',
      writeTombstone: false,
      friendlyIndexError: false,
    })
    write(`Removed: ${removed.text}\n`)
    return 0
  }

  if (action === 'search') {
    const keyword = opts._.slice(2).join(' ')
    const groups: any[] = globalOnly ? [['global', await loadScope('global')]] : [['project', await loadScope('project')], ['global', await loadScope('global')]]
    const rows = []
    for (const [scope, entries] of groups) {
      for (const entry of searchMemory(entries, keyword)) {
        rows.push(`[${scope}] ${entry.date ? `[${entry.date}] ` : ''}${entry.text}`)
      }
    }
    if (rows.length === 0) write('(no matches)\n')
    else write(`${rows.join('\n')}\n`)
    return 0
  }

  if (action === 'compress') {
    const scope = opts.all ? 'all' : globalOnly ? 'global' : 'project'
    const result: any = await compactMemory(cwd, { scope })
    if (scope === 'all') result.results.forEach(item => write(`${compactMemoryLine(item)}\n`))
    else write(`${compactMemoryLine(result)}\n`)
    return 0
  }

  if (action === 'review') {
    const { runMemoryReviewCommand } = await import('./memory-candidates.ts')
    return runMemoryReviewCommand({ ...opts, cwd })
  }

  throw new Error(`unknown memory action "${action}" (use list, add, remove, search, compress, review, history)`)
}