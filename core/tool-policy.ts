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

const DESTRUCTIVE_BUILTIN_NAMES = new Set(['PortKill', 'VersionRollback'])
const APPROVAL_MODES = new Set(['auto', 'ask', 'never'])
const RESUME_POLICIES = new Set(['reuse', 'manual', 'readonly_safe_retry'])

// 工具语义元数据归一化：供注册表定义、权限提示与外部消费方查询，不下发到模型 API 线表。
// 外部 MCP 自报的 hint 只用于加强提示或收紧判定，绝不凭 hint 放宽只读、幂等或恢复语义。
export function toolMetadataFor(name, toolDef: any = null) {
  const key = String(name ?? toolDef?.name ?? '')
  const isMcp = key.startsWith('mcp__')
  const policy = toolPolicyFor(key, toolDef)
  const ann = toolDef?.annotations && typeof toolDef.annotations === 'object' ? toolDef.annotations : {}
  const readOnly = toolDef?.readOnly === true
  const parallelSafe = policy.parallelRead === true
  const timeoutRaw = Number(toolDef?.timeoutMs)

  const destructive = typeof toolDef?.destructive === 'boolean'
    ? toolDef.destructive
    : isMcp
      ? ann.destructiveHint === true // 自报 false 只作参考，不据此把写工具标成“非破坏可忽略”
      : DESTRUCTIVE_BUILTIN_NAMES.has(key)

  const idempotent = typeof toolDef?.idempotent === 'boolean'
    ? toolDef.idempotent
    : readOnly && (!isMcp || ann.idempotentHint !== false) // 写工具绝不因自报 idempotentHint:true 变成幂等

  return {
    readOnly,
    destructive,
    idempotent,
    openWorld: typeof toolDef?.openWorld === 'boolean' ? toolDef.openWorld : Boolean(policy.externalContent || ann.openWorldHint === true),
    approval: APPROVAL_MODES.has(toolDef?.approval) ? toolDef.approval : readOnly ? 'auto' : 'ask',
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : null,
    parallelSafe, // 与实际批调度器 isParallelReadTool 完全一致（例如 TodoWrite readOnly 但 parallelSafe=false）
    // 声明性分类元数据：会话恢复仍遵循“未完成不自动重放”底线，本字段不触发隐式副作用重放。
    resumePolicy: RESUME_POLICIES.has(toolDef?.resumePolicy)
      ? toolDef.resumePolicy
      : readOnly && parallelSafe ? 'readonly_safe_retry' : 'manual',
    deferLoading: toolDef?.deferLoading === true || isMcp,
  }
}