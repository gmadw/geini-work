// Route Worker 运行时选择：默认 geini 内置 Agent；`acp:<runner>` 把任务交给本机已登录的 ACP runner 子进程。
// 纯函数：只归一化与校验，不读配置、不拉起进程；runner 是否存在由宿主在派发时检查。

const NAME_RE = /^[A-Za-z0-9._-]+$/

export const WORKER_RUNTIME_GENIE = 'geini'

function runnerNameOf(value) {
  const name = String(value ?? '').trim()
  if (!name) return { error: 'runtime 里的 ACP runner 名字不能为空' }
  if (!NAME_RE.test(name)) return { error: `ACP runner 名字 "${name}" 只能包含字母、数字、点、下划线和短横线` }
  return { name }
}

// 接受：省略 / '' / 'geini' → 默认内置；'acp:<name>'；{ acp: '<name>' }；{ type: 'acp', name: '<name>' }。
export function parseWorkerRuntime(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, runtime: '', kind: 'geini', runner: '' }
  if (typeof raw === 'string') {
    const value = raw.trim()
    if (!value || value === 'geini') return { ok: true, runtime: WORKER_RUNTIME_GENIE, kind: 'geini', runner: '' }
    if (value.startsWith('acp:')) {
      const parsed = runnerNameOf(value.slice(4))
      if (parsed.error) return { ok: false, runtime: '', kind: 'invalid', runner: '', error: parsed.error }
      return { ok: true, runtime: `acp:${parsed.name}`, kind: 'acp', runner: parsed.name }
    }
    return { ok: false, runtime: '', kind: 'invalid', runner: '', error: `不支持的 worker runtime "${value}"：只能是 "geini" 或 "acp:<runnerName>"` }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const source = raw.acp ?? raw.name
    const isAcp = raw.acp !== undefined || raw.type === 'acp' || raw.kind === 'acp'
    if (isAcp) {
      const parsed = runnerNameOf(source)
      if (parsed.error) return { ok: false, runtime: '', kind: 'invalid', runner: '', error: parsed.error }
      return { ok: true, runtime: `acp:${parsed.name}`, kind: 'acp', runner: parsed.name }
    }
    if (raw.type === 'geini' || raw.kind === 'geini' || raw.geini === true) {
      return { ok: true, runtime: WORKER_RUNTIME_GENIE, kind: 'geini', runner: '' }
    }
  }
  return { ok: false, runtime: '', kind: 'invalid', runner: '', error: 'runtime 只能是 "geini"、"acp:<runnerName>" 或 { "acp": "<runnerName>" }' }
}

// 任务级 runtime 优先于画像 runtime；都没写时用默认 geini。
export function resolveWorkerRuntime(task, profile) {
  const taskRaw = task?.runtime
  const profileRaw = profile?.runtime
  if (profile?.runtimeError) return { ok: false, runtime: '', kind: 'invalid', runner: '', error: profile.runtimeError }
  const chosen = taskRaw !== undefined && taskRaw !== null && taskRaw !== '' ? taskRaw : profileRaw
  const parsed = parseWorkerRuntime(chosen)
  return parsed.ok ? parsed : { ...parsed, error: `Worker runtime 无效：${parsed.error}` }
}

export function isAcpRuntime(runtime) {
  return typeof runtime === 'string' && runtime.startsWith('acp:') && runtime.length > 4
}
