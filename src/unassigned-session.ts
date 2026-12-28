// TUI / REPL 的「未指定项目」会话入口：不绑定工作区时固定走全局助理模式，
// 选择真实目录后再切回按项目加载路由表的普通助理模式。

import { homedir } from 'node:os'
import { t } from '../core/i18n.ts'
import { enterAssistant, leaveAssistant } from './assistant.ts'
import { ensureUnassignedWorkspaceDir, isUnassignedWorkspace } from './unassigned-workspace.ts'

export async function enterUnassignedSession(agent, { onWorkspaceSwitch }: any = {}) {
  const previous = agent.cwd
  const target = await ensureUnassignedWorkspaceDir()
  await agent.switchWorkspace(target)
  // 已经处于项目助理模式时先退回普通状态，免得把 Router 状态当成 previous 记进新会话。
  if (agent.role === 'router') await leaveAssistant(agent)
  await enterAssistant(agent, { global: true })
  if (typeof onWorkspaceSwitch === 'function') {
    await onWorkspaceSwitch({ from: previous, to: target, session: agent.session })
  }
  return agent.session
}

export function cdBaseDirectory(cwd) {
  return isUnassignedWorkspace(cwd) ? homedir() : cwd
}

export function workspaceDisplayLabel(cwd) {
  return isUnassignedWorkspace(cwd) ? t('未指定项目') : cwd
}

export function unassignedAssistantHint(agent, wanted) {
  if (!isUnassignedWorkspace(agent.cwd)) return null
  const verb = String(wanted ?? '').trim().toLowerCase()
  if (!verb || verb === 'off') return t('未指定项目的会话固定使用助理模式；先用 /cd <目录> 选择项目')
  return null
}

// 离开未指定项目后保留助理模式，但按新工作区重建路由表；重新进入未指定项目则切到全局模式。
export async function refreshAssistantAfterCd(agent, previousCwd) {
  const wasUnassigned = isUnassignedWorkspace(previousCwd)
  const nowUnassigned = isUnassignedWorkspace(agent.cwd)
  if (wasUnassigned === nowUnassigned) return
  if (agent.role === 'router') await leaveAssistant(agent)
  if (nowUnassigned) await enterAssistant(agent, { global: true })
  else await enterAssistant(agent)
}