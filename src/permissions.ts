import { TOOL_BY_NAME } from './tools.ts'
import { decide as coreDecide, authorize as coreAuthorize } from '../core/permissions.ts'

export {
  MODES,
  MODE_HELP,
  PermissionError,
  isReadOnlyBashCommand,
  UNATTENDED_UNSAFE_MODES,
  assertModeForHost,
  parseUnattendedGrant,
  allowsUnattendedMode,
  formatUnattendedNotice,
} from '../core/permissions.ts'

const BUILTIN_READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'TodoWrite', 'Skill'])

function isReadOnlyTool(name, registry = null) {
  const tool = registry ? registry.get(name) : TOOL_BY_NAME.get(name)
  return tool?.readOnly === true || BUILTIN_READ_ONLY.has(name)
}

// registry 由调用方（Agent）传入：runtime 自带的工具只在它自己的表里，
// 不传时回退全局表，保持旧调用的语义不变。
export function decide(args = {}) {
  const { registry, ...rest }: any = args
  return coreDecide({ ...rest, isReadOnlyTool: rest.isReadOnlyTool ?? (name => isReadOnlyTool(name, registry)) })
}

export async function authorize(args = {}) {
  const { registry, ...rest }: any = args
  return coreAuthorize({ ...rest, isReadOnlyTool: rest.isReadOnlyTool ?? (name => isReadOnlyTool(name, registry)) })
}
