// 执行 Agent 的工具白名单：Router 派发时按画像解析，画像没写就是项目自己的完整工具集。
// 名字对不上必须当场报错：静默丢掉会让执行 Agent 拿到空工具集，模型却照样发工具调用，
// 于是每个调用都撞成 "not allowed"，再被它换个名字重试到轮次上限。

import { toolDefinitions } from './tools.ts'

// 编排归 Router：派发、感知、排期、提问与破坏性回退都不外包，Task 也留给 Router 统一编排。
export const WORKER_EXCLUDED = new Set([
  'Route',
  'RouteManage',
  'Supervise',
  'Perceive',
  'Space',
  'CronCreate',
  'VersionTrace',
  'VersionRollback',
  'AskUserQuestion',
  'Task',
  'TaskManage',
  // 外部智能体派发属于编排行为且自带权限桥/worktree 约束；Worker 与子代理默认不外派，归 Router/宿主持有。
  'AcpCall',
])

const EXCLUDED_KEYS = new Set([...WORKER_EXCLUDED].map(name => name.toLowerCase()))

export function resolveWorkerTools(profile, registry = null) {
  const available = new Map<any, any>(toolDefinitions(registry).map(tool => [tool.name.toLowerCase(), tool.name]))
  // Skill 是按需注册的工具（没有开启技能时不在 wire 表里）：默认 Worker 白名单预先带上它，
  // 否则 Worker 运行中途开启技能后再调 Skill 会被 allowedTools 拦成 not_allowed。
  if (!available.has('skill')) available.set('skill', 'Skill')
  const names = [...available.values()]

  if (!profile?.tools?.length) {
    return new Set(names.filter(name => !WORKER_EXCLUDED.has(name)))
  }

  const resolved = new Set()
  const unknown = []
  const forbidden = []
  for (const raw of profile.tools) {
    const wanted = String(raw ?? '').trim()
    const key = wanted.toLowerCase()
    if (EXCLUDED_KEYS.has(key)) forbidden.push(wanted)
    else if (!available.has(key)) unknown.push(wanted || '(空)')
    else resolved.add(available.get(key))
  }

  if (unknown.length) {
    throw new Error(
      `画像 "${profile.name}" 的 tools 里有不存在的工具：${unknown.join('、')}。` +
        `可用工具（大小写不敏感）：${names.join('、')}`,
    )
  }
  if (forbidden.length) {
    throw new Error(
      `画像 "${profile.name}" 的 tools 里有编排类工具：${forbidden.join('、')}。` +
        '这些只能由 Router 使用，执行 Agent 拿不到',
    )
  }
  return resolved
}
