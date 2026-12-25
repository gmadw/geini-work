// 版本追溯与回退的纯部分：解析 git 输出、把回退请求变成带安全检查的命令序列。
// 真正执行 git 的在宿主层；这里只负责"该不该做、怎么做、怎么撤"。

const FIELD = '\u001f'
const RECORD = '\u001e'

export const LOG_FORMAT = `%H${FIELD}%h${FIELD}%an${FIELD}%aI${FIELD}%s${RECORD}`

export function parseLog(text) {
  return String(text ?? '')
    .split(RECORD)
    .map(record => record.trim())
    .filter(Boolean)
    .map(record => {
      const [hash = '', short = '', author = '', date = '', subject = ''] = record.split(FIELD)
      return { hash, short, author, date, subject }
    })
    .filter(commit => commit.hash)
}

export function parseNumstat(text) {
  const files = []
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue
    const [added, deleted, ...rest] = line.split('\t')
    const path = rest.join('\t').trim()
    if (!path) continue
    // 二进制文件的 numstat 是 "-"，不能当数字用。
    files.push({
      path,
      added: added === '-' ? null : Number(added) || 0,
      deleted: deleted === '-' ? null : Number(deleted) || 0,
      binary: added === '-',
    })
  }
  return files
}

export function parseStatus(text) {
  const entries = []
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue
    const code = line.slice(0, 2)
    const path = line.slice(3).trim()
    if (!path) continue
    entries.push({ code, path, untracked: code === '??' })
  }
  return entries
}

export function isDirty(entries) {
  return (entries ?? []).length > 0
}

export function backupBranchName(stamp) {
  const safe = String(stamp ?? '').replace(/[^0-9A-Za-z._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '')
  return `geini/rollback-backup-${safe || 'snapshot'}`
}

function normalizeScope(scope) {
  const value = String(scope ?? 'project').trim().toLowerCase()
  return value === 'file' ? 'file' : 'project'
}

// 回退是破坏性操作：这里把"能不能做"和"做了怎么撤"都算清楚，宿主只负责照着执行。
export function planRollback({
  scope = 'project',
  rev = '',
  file = '',
  status = [],
  confirm = false,
  allowDirty = false,
  stamp = '',
}: any = {}) {
  const target = normalizeScope(scope)
  const revision = String(rev ?? '').trim()
  if (!revision) {
    return { ok: false, reason: 'missing_rev', hint: '回退需要 rev：先跑 VersionTrace 拿到要回到的提交哈希' }
  }
  if (target === 'file' && !String(file ?? '').trim()) {
    return { ok: false, reason: 'missing_file', hint: 'scope=file 时必须给 file：只回退一个文件，其余改动保持不动' }
  }
  if (confirm !== true) {
    return {
      ok: false,
      reason: 'unconfirmed',
      hint: '回退会覆盖当前内容：确认目标无误后带 confirm: true 再调用一次',
    }
  }

  const dirty = isDirty(status)
  if (dirty && !allowDirty) {
    return {
      ok: false,
      reason: 'dirty_tree',
      hint: `工作区有 ${status.length} 处未提交改动：先提交或丢弃，或者带 allow_dirty: true（会先 stash 存档）`,
      dirty,
    }
  }

  const warnings = []
  const commands = []
  if (dirty) {
    warnings.push(`工作区有 ${status.length} 处未提交改动，先 stash 存档再回退`)
    commands.push(['stash', 'push', '-u', '-m', `geini rollback ${revision}`])
  }

  const backupBranch = backupBranchName(stamp)
  if (target === 'file') {
    const path = String(file).trim()
    commands.push(['checkout', revision, '--', path])
    warnings.push(`只回退 ${path}：其余文件保持当前状态，改动留在工作区里可再提交`)
    return { ok: true, scope: target, rev: revision, file: path, backupBranch: null, commands, warnings }
  }

  // 整项目回退会移动分支指针：先留一条备份分支，回退后仍然能回到原来的提交。
  commands.push(['branch', '-f', backupBranch, 'HEAD'])
  commands.push(['reset', '--hard', revision])
  warnings.push(`已把当前 HEAD 记到分支 ${backupBranch}；要撤销回退就 git reset --hard ${backupBranch}`)
  return { ok: true, scope: target, rev: revision, file: null, backupBranch, commands, warnings }
}

export function describeRollback(plan, { project = '' }: any = {}) {
  if (!plan?.ok) return `回退被拒绝（${plan?.reason}）：${plan?.hint ?? ''}`
  const where = project ? `项目 ${project}：` : ''
  const scope = plan.scope === 'file' ? `文件 ${plan.file} ` : '整个项目'
  const lines = [`${where}已回退${scope}到 ${plan.rev}`]
  for (const warning of plan.warnings) lines.push(`- ${warning}`)
  return lines.join('\n')
}
