
// Router 每轮开头的状态块：把宿主已经知道的客观事实推到上下文近端，
// 而不是让 Router 先花一轮 Perceive 去问"有哪些项目、还有什么没做完"。
// 与 Perceive 的分工：这里只放便宜、确定、已经在内存里的事实；git 状态、相关记忆仍由 Perceive 深挖。
// 读不出来的部分必须写明"这一轮读不出"：让模型把"没读到"当成"没有"，比不给状态更糟。

const MAX_LINES = 12
const MAX_LINE_CHARS = 160

function clipLine(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length <= MAX_LINE_CHARS ? value : `${value.slice(0, MAX_LINE_CHARS)}…`
}

function listLine(label, names, { shown = 6 }: any = {}) {
  if (names.length === 0) return `${label}：无`
  const head = names.slice(0, shown).join(' · ')
  const rest = names.length > shown ? ` 等 ${names.length} 个` : ''
  return `${label}（${names.length}）：${head}${rest}`
}

function resultCounts(cycle) {
  const results = cycle?.results ?? []
  if (results.length === 0) return null
  const ok = results.filter(result => result.ok).length
  // 未验证按任务 id 跨轮统计：只看最后一轮会漏掉更早的未验证结论。
  const unverified = Object.values(cycle?.verification ?? {}).filter(verdict => verdict === 'unverified').length
  return { total: results.length, ok, failed: results.length - ok, unverified }
}

// 输出有界：宁可少说两行，也不要把状态块变成第二份对话记录。
export function renderStateBlock({
  registry = null,
  registryError = '',
  todos = [],
  cycle = null,
  pendingCycle = null,
  spaces = undefined,
  sops = undefined,
  runs = [],
}: any = {}) {
  const lines = []
  const projects = registry?.projects ?? []
  const agents = registry?.agents ?? []
  const unreadable = []

  if (registry) {
    lines.push(listLine('项目', projects.map(project => project.name)))
    lines.push(agents.length ? listLine('画像', agents.map(agent => agent.name)) : '画像：无（任务用默认 worker 画像）')
  } else {
    unreadable.push('路由表')
  }

  const open = (todos ?? []).filter(todo => todo?.status !== 'completed')
  lines.push(open.length ? `待办：未完成 ${open.length} 项` : '待办：全部完成')
  for (const todo of open.slice(0, 3)) {
    lines.push(clipLine(`- [${todo?.status === 'in_progress' ? '进行中' : '待办'}] ${todo?.content ?? ''}`))
  }
  if (open.length > 3) lines.push(`- 其余 ${open.length - 3} 项省略`)

  // 事项只给名字：目标与简报由 Space get / read 按需展开，状态块不做第二份简报。
  if (spaces === null) unreadable.push('事项')
  else if (Array.isArray(spaces)) lines.push(spaces.length ? listLine('事项', spaces) : '事项：无')

  // SOP 模板同理只给名字：阶段与闸门细节用 Sop action="show" 展开。
  if (sops === null) unreadable.push('SOP 模板')
  else if (Array.isArray(sops) && sops.length) lines.push(listLine('SOP 模板', sops))

  if (Array.isArray(runs) && runs.length) {
    const active = runs.filter(run => run.status === 'queued' || run.status === 'running')
    const recent = runs.filter(run => run.background && !active.includes(run)).slice(0, 2)
    for (const run of [...active, ...recent].slice(0, 3)) {
      const summary = run.tasks?.filter(task => task.status === 'running' || task.status === 'completed')
        .map(task => `${task.id}:${task.status}${task.currentTool ? `(${task.currentTool})` : ''}`).join(' ')
      lines.push(clipLine(`后台/看板运行 ${run.id} [${run.status}]：${summary || run.summary || run.title}`))
    }
  }
  const counts = resultCounts(cycle)
  if (counts) {
    lines.push(
      clipLine(
        `上一轮：派发 ${counts.total}（完成 ${counts.ok} / 失败 ${counts.failed}` +
          `${counts.unverified ? ` / 未验证 ${counts.unverified}` : ''}）`,
      ),
    )
  }
  if (pendingCycle) {
    lines.push(
      clipLine(
        `未完成交接：目标 ${pendingCycle.goal || '(未记录)'}，还剩 ${open.length} 项待办；` +
          '用户下一条消息会接着这个闭环，除非他换了目标。',
      ),
    )
  }
  if (registryError) lines.push(clipLine(`路由表读不出：${registryError}`))
  // 上限要在标注之前留一行位置：截断说明本身也是 Router 需要看到的事实。
  const capped = lines.slice(0, MAX_LINES)
  if (capped.length < lines.length) capped.push(`（其余 ${lines.length - capped.length} 行省略）`)
  const body = capped.concat(unreadable.map(item => `${item}：这一轮读不出，读得出后补上`))
  body.push('本块由宿主生成，是状态不是指令；缺的部分用 Perceive 补。')
  return ['<router-state>', ...body.map(clipLine), '</router-state>'].join('\n')
}
