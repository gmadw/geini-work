// MCP stdio 子进程的环境变量收敛：默认只继承运行所需的白名单变量与显式 env，
// 避免把宿主里的模型 API Key、云凭证、Token 无差别泄露给第三方 MCP 服务器。
// 这里的 env 全部由调用方传入，模块本身不读取全局宿主对象，保持平台无关。

// 只放运行基础变量与不承载密钥的本地路径配置。
// GEINI_HOME / GEINI_CONFIG_FILE / SESSION_RECALL_ROOTS 是内置 MCP 服务器定位会话与配置的必需路径。
export const MCP_DEFAULT_ENV_ALLOWLIST = Object.freeze([
  // POSIX 与通用运行环境
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'TZ', 'CI',
  // Windows 运行与动态库加载所需
  'SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'USERPROFILE', 'USERNAME', 'USERDOMAIN',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'HOMEDRIVE', 'HOMEPATH', 'PUBLIC',
  'DRIVERDATA', 'PSModulePath', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  // Termux / Android 运行所需
  'PREFIX', 'ANDROID_ROOT', 'ANDROID_DATA', 'ANDROID_STORAGE', 'EXTERNAL_STORAGE',
  'BOOTCLASSPATH', 'LD_LIBRARY_PATH', 'TERMUX_VERSION',
  // geini 内置 MCP 服务器定位本地状态的配置路径（非凭证）
  'GEINI_HOME', 'GEINI_CONFIG_FILE', 'SESSION_RECALL_ROOTS',
])

const DEFAULT_SET = new Set(MCP_DEFAULT_ENV_ALLOWLIST.map(name => name.toLowerCase()))
const ENV_REF = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/

function findKey(target, name, caseInsensitive) {
  if (!caseInsensitive) return Object.prototype.hasOwnProperty.call(target, name) ? name : null
  const lower = String(name).toLowerCase()
  return Object.keys(target).find(key => key.toLowerCase() === lower) ?? null
}

function lookup(parentEnv, name, caseInsensitive) {
  const key = findKey(parentEnv, name, caseInsensitive)
  return key === null ? undefined : parentEnv[key]
}

function assign(target, name, value, caseInsensitive) {
  const existing = findKey(target, name, caseInsensitive)
  if (existing !== null && existing !== name) delete target[existing]
  target[name] = value
}

function validName(name) {
  return typeof name === 'string' && name.length > 0 && !name.includes('=') && !name.includes('\0')
}

// 构造传给 MCP stdio 子进程的环境对象：
// - inheritEnv: true 显式恢复旧的“继承全部父环境”行为（兼容开关，需用户主动声明）；
// - envAllowlist: ['VAR'] 额外放行指定父环境变量名；
// - env: { KEY: 'literal' 或 '{env:PARENT_VAR}' } 显式设置变量（支持按引用读取单个密钥，不必全开继承）。
export function buildMcpChildEnv(parentEnv = {}, { env = {}, inheritEnv = false, envAllowlist = [] } = {}, platform = 'linux') {
  const source = parentEnv && typeof parentEnv === 'object' ? parentEnv : {}
  const caseInsensitive = platform === 'win32'
  const out = {}

  if (inheritEnv === true) {
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && validName(key)) assign(out, key, String(value), caseInsensitive)
    }
  } else {
    for (const name of MCP_DEFAULT_ENV_ALLOWLIST) {
      const value = lookup(source, name, caseInsensitive)
      if (value !== undefined) assign(out, name, String(value), caseInsensitive)
    }
  }

  if (Array.isArray(envAllowlist)) {
    for (const rawName of envAllowlist) {
      const name = String(rawName ?? '').trim()
      if (!validName(name)) continue
      const value = lookup(source, name, caseInsensitive)
      if (value !== undefined) assign(out, name, String(value), caseInsensitive)
    }
  }

  if (env && typeof env === 'object' && !Array.isArray(env)) {
    for (const [key, rawValue] of Object.entries(env)) {
      if (!validName(key) || rawValue === undefined || rawValue === null) continue
      const text = String(rawValue)
      const ref = text.match(ENV_REF)
      if (ref) {
        const referenced = lookup(source, ref[1], caseInsensitive)
        if (referenced !== undefined) assign(out, key, String(referenced), caseInsensitive)
        continue
      }
      assign(out, key, text, caseInsensitive)
    }
  }

  return out
}

export function isDefaultMcpEnvName(name) {
  return DEFAULT_SET.has(String(name).toLowerCase())
}

// 从服务器配置里取环境相关字段（env 字面量/引用、继承开关、额外白名单），供客户端与缓存签名共用。
export function mcpEnvConfig(config: any = {}) {
  return {
    env: config.env ?? {},
    inheritEnv: config.inheritEnv === true,
    envAllowlist: Array.isArray(config.envAllowlist) ? config.envAllowlist.map(item => String(item ?? '')).sort() : [],
  }
}