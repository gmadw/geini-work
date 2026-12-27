// 宿主切换权限模式的统一闸门与子代理收窄：/mode 与 Web /api/mode 共用，避免只改顶层 agent.mode。
import { assertModeForHost } from '../permissions.ts'

const MODE_ORDER = ['plan', 'default', 'acceptEdits', 'bypassPermissions']

export function capSubagentMode(child, ceiling) {
  if (!child) return
  const childRank = MODE_ORDER.indexOf(child.mode)
  const ceilingRank = MODE_ORDER.indexOf(ceiling)
  const next = childRank > ceilingRank && ceilingRank >= 0 ? ceiling : child.mode
  child.mode = next
  if (child.subagentMeta) child.subagentMeta = { ...child.subagentMeta, mode: next }
}

// 收紧模式时同步压窄已缓存子代理；放宽模式不自动抬高子代理原有档位。
export function tightenAgentMode(agent, mode) {
  if (!agent) return
  agent.mode = mode
  for (const child of agent.subagents?.values?.() ?? []) capSubagentMode(child, mode)
}

export function applyHostModeChange(agent, mode) {
  assertModeForHost(mode, { interactive: agent?.unattended !== true, host: 'geini /mode', allow: agent?.unattendedGrant ?? [] })
  tightenAgentMode(agent, mode)
}
