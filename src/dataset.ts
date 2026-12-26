// 轨迹数据集导出的宿主适配：定位会话文件、加载账本事件并写出脱敏 JSONL。
import { homedir } from 'node:os'
import path from 'node:path'
import { collectEnvSecretValues } from '../core/tool-output.ts'
import { buildTrajectoryRecords, datasetStats } from '../core/dataset.ts'
import { writeFileAtomic } from './fs-atomic.ts'
import { Session } from './session.ts'

async function locateSessions({ cwd, sessionIds, all, limit }) {
  if (Array.isArray(sessionIds) && sessionIds.length) {
    const located = []
    for (const id of sessionIds) {
      const found = await Session.findWorkspace(id, { currentCwd: cwd }).catch(() => null)
      located.push({ id, workspace: found?.workspace || cwd })
    }
    return located
  }
  if (all) {
    const items = await Session.summariesAll({ limit })
    return items.map(item => ({ id: item.id, workspace: item.workspace || cwd }))
  }
  const files = await Session.list(cwd)
  return files.slice(0, Math.max(1, limit)).map(name => ({ id: name.replace(/\.jsonl$/, ''), workspace: cwd }))
}

// 收集轨迹记录。返回 { records, errors, summary }；单个会话读失败不拖垮整批，错误进 errors。
export async function collectTrajectoryRecords({
  cwd,
  sessionIds = null,
  all = false,
  limit = 20,
  maxChars = 2000,
  secrets = collectEnvSecretValues(process.env),
  home = homedir(),
  now = new Date().toISOString(),
}: any = {}): Promise<any> {
  const resolved = path.resolve(cwd || process.cwd())
  const targets = await locateSessions({ cwd: resolved, sessionIds, all, limit })
  const records = []
  const errors = []
  const seen = new Set()
  for (const target of targets) {
    const key = `${target.id}\u0000${target.workspace}`
    if (seen.has(key)) continue
    seen.add(key)
    const workspace = target.workspace || resolved
    try {
      const { events } = await Session.load(workspace, target.id)
      const redactions = []
      if (home) redactions.push({ from: home, to: '~' })
      redactions.push({ from: workspace, to: '<workspace>' })
      if (resolved !== workspace) redactions.push({ from: resolved, to: '<workspace>' })
      records.push(...buildTrajectoryRecords(events, {
        sessionId: target.id,
        workspace: path.basename(workspace) || 'workspace',
        secrets,
        redactions,
        maxChars,
        now,
      }))
    } catch (error) {
      errors.push(`${target.id}：${error.message}`)
    }
  }
  return { records, errors, summary: datasetStats(records) }
}

// 写出 JSONL：每条记录一行，原子落盘，返回摘要所需的全部计数（不含轨迹正文）。
export async function exportTrajectories({ cwd, out, ...rest }: any = {}): Promise<any> {
  const resolvedCwd = path.resolve(cwd || process.cwd())
  const resolvedOut = path.resolve(resolvedCwd, out || path.join('.geini', 'datasets', 'trajectories.jsonl'))
  const collected = await collectTrajectoryRecords({ cwd: resolvedCwd, ...rest })
  const content = collected.records.length
    ? `${collected.records.map(record => JSON.stringify(record)).join('\n')}\n`
    : ''
  await writeFileAtomic(resolvedOut, content)
  return { out: resolvedOut, bytes: Buffer.byteLength(content, 'utf8'), errors: collected.errors, summary: collected.summary }
}