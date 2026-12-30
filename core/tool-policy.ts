// 工具策略元数据：并发安全、外部不可信边界、秘密脱敏、自分页与工件落盘追踪的唯一声明处。
// 纯数据与纯函数，不碰 IO；agent / tools / tool-output 统一从这里查询，避免硬编码名单各自漂移。

export const BUILTIN_TOOL_POLICY = {
  Read: { parallelRead: true, selfPaged: true },
  Glob: { parallelRead: true, selfPaged: true },
  Grep: { parallelRead: true, selfPaged: true },
  ViewMedia: { parallelRead: true },
  Recall: { parallelRead: true },
  OutputFetch: { parallelRead: true, selfPaged: true },
  DataMap: { parallelRead: true, selfPaged: true },
  TableQuery: { parallelRead: true, selfPaged: true },
  ToolSearch: { parallelRead: true },
  PortCheck: { parallelRead: true },
  ProjectProfile: { parallelRead: true },
  Bash: { selfPaged: true, redactSecrets: true },
  WebFetch: { externalContent: true, redactSecrets: true },
  WebSearch: { externalContent: true, redactSecrets: true },
  Write: { artifactWrite: true },
  Edit: { artifactWrite: true },
}

// 原静态只读并行名单（与第一阶段契约完全一致）；元数据模式下采信的 MCP readOnlyHint（内置或 trustReadOnlyHint）工具也可安全并行。
export const LEGACY_PARALLEL_READ_NAMES = Object.freeze([
  'Read',
  'Glob',
  'Grep',
  'ViewMedia',
  'Recall',
  'ToolSearch',
  'PortCheck',
  'ProjectProfile',
])

export const PARALLEL_READ_SCHEDULE_BLOCK = [
  '# 只读工具并行',
  '同一轮里相互独立、不修改文件的只读调用（读文件、搜索、声明只读的 MCP 工具）尽量在一次回复中一起发出，减少串行等待与往返；有依赖关系或会写入/改变状态的调用仍按顺序逐个执行。',
].join('\n')

export function toolPolicyFor(name, toolDef = null) {
  const key = String(name ?? '')
  const local = BUILTIN_TOOL_POLICY[key] ?? {}
  const isMcp = key.startsWith('mcp__')
  const externalContent = local.externalContent ?? isMcp
  return {
    parallelRead: local.parallelRead ?? (isMcp && toolDef?.readOnly === true),
    externalContent,
    redactSecrets: local.redactSecrets ?? externalContent,
    selfPaged: local.selfPaged === true,
    artifactWrite: local.artifactWrite === true,
  }
}

export function isExternalContentTool(name) {
  return toolPolicyFor(name).externalContent
}

export function isSelfPagedTool(name) {
  return toolPolicyFor(name).selfPaged
}

export function isArtifactWriteTool(name) {
  return toolPolicyFor(name).artifactWrite
}

export function isParallelReadTool(name, toolDef = null) {
  return toolPolicyFor(name, toolDef).parallelRead
}