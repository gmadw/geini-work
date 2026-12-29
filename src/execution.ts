// Bash 执行后端的宿主适配：探测本机是否有 docker / ssh 客户端，并给出可缓存的执行前检查。
import { spawnSync } from 'node:child_process'
import { normalizeExecution } from '../core/exec-backend.ts'
import { executionRefusal } from '../core/exec-backend.ts'
import { effectiveSandboxStatus, sandboxRefusal } from '../core/sandbox.ts'

const probeCache = new Map()

// 探测本机客户端是否可用；模块级缓存避免每条 Bash 都 fork 一次 --version。
export function probeBackend(backend) {
  if (backend === 'local') return { ok: true, reason: '' }
  const bin = backend === 'docker' ? 'docker' : 'ssh'
  const args = backend === 'docker' ? ['--version'] : ['-V']
  const cached = probeCache.get(backend)
  if (cached) return cached
  const result = spawnSync(bin, args, { timeout: 2000, stdio: 'ignore', windowsHide: true })
  const verdict = result.error
    ? { ok: false, reason: `未找到 ${bin}（${(result.error as any).code || result.error.message}）` }
    : result.status === 0
      ? { ok: true, reason: '' }
      : { ok: false, reason: `${bin} 不可用（退出码 ${result.status}）` }
  probeCache.set(backend, verdict)
  return verdict
}

export function resetExecutionProbe() {
  probeCache.clear()
}

// 归一化配置并探测可用性。配置非法时标 invalid 并 fail-closed，避免“配错了却退回本地执行”。
export function resolveExecution(raw, { probe = probeBackend }: any = {}): any {
  const { config, errors } = normalizeExecution(raw)
  if (errors.length) {
    return { ...config, available: false, invalid: true, reason: `配置错误：${errors.join('；')}` }
  }
  if (config.backend === 'local') return { ...config, available: true, reason: '' }
  const probed = probe(config.backend)
  return { ...config, available: probed.ok === true, reason: probed.ok ? '' : (probed.reason || '客户端不可用') }
}

// 执行前检查的统一入口：先看重启型沙箱（P1-5），再看执行后端。返回 null 表示放行。
export function bashPreflight(config, sandbox, execution = null, toolName = 'Bash') {
  const status = execution ?? resolveExecution(config?.execution)
  const sandboxReason = sandboxRefusal(effectiveSandboxStatus(sandbox, status), toolName)
  if (sandboxReason) return { blockedBy: 'sandbox', reason: sandboxReason }
  const executionReason = executionRefusal(status, toolName)
  if (executionReason) return { blockedBy: 'execution', reason: executionReason }
  return null
}