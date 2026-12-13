import { TOOL_BY_NAME } from './tools.js'
import { decide as coreDecide, authorize as coreAuthorize } from '../core/permissions.js'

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
} from '../core/permissions.js'

const BUILTIN_READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'TodoWrite', 'Skill'])

function isReadOnlyTool(name) {
  return TOOL_BY_NAME.get(name)?.readOnly === true || BUILTIN_READ_ONLY.has(name)
}

export function decide(args) {
  return coreDecide({ isReadOnlyTool, ...args })
}

export async function authorize(args) {
  return coreAuthorize({ isReadOnlyTool, ...args })
}
