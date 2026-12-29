// AI生成
import { thinkingLevel, thinkingPatch } from './thinking.ts'
import { isVerificationCommand } from './completion-gate.ts'

const LEVELS = ['low', 'medium', 'high', 'max']
const STATES = new WeakMap()
const BASE_THINKING = new WeakMap()

function levelIndex(level) {
  return Math.max(0, LEVELS.indexOf(level))
}

function raisedLevel(initial, signals) {
  const score = signals.inputErrors * 2 + signals.editFailures * 2 + signals.testFailures * 2
    + signals.otherFailures + Math.max(0, signals.repeatedFailures - 1) * 2
    + (signals.files.length >= 6 ? 2 : 0)
  const target = score >= 6 ? 'max' : score >= 3 ? 'high' : score >= 1 ? 'medium' : initial
  return LEVELS[Math.max(levelIndex(initial), levelIndex(target))]
}

function configMatchesPatch(config, patch) {
  if (!patch || config.thinkingMode !== patch.thinkingMode) return false
  if ('reasoningEffort' in patch && (config.reasoningEffort ?? undefined) !== patch.reasoningEffort) return false
  return true
}

// 策略会把 agent.config 临时改成 thinkingMode:'on' + 当前档位；跨轮计算必须读用户原始思考配置，
// 否则 turn 1 升到 max 后 turn 2 会把策略自己写入的 on/max 当成用户显式设置而卡在 max。
function thinkingBaseFor(agent) {
  const config = agent.config ?? {}
  let record = BASE_THINKING.get(agent)
  if (!record) {
    record = { baseMode: config.thinkingMode, baseEffort: config.reasoningEffort, lastPatch: null, patched: false }
    BASE_THINKING.set(agent, record)
    return { record, externalChange: false }
  }
  const externalChange = Boolean(record.patched && !configMatchesPatch(config, record.lastPatch))
  if (externalChange) {
    // 用户在两次请求之间显式改了思考设置（如 /models 或 Web 面板）：外部意图成为新基线。
    record.baseMode = config.thinkingMode
    record.baseEffort = config.reasoningEffort
    record.lastPatch = null
    record.patched = false
  }
  return { record, externalChange }
}

function policyConfigView(config, record) {
  return { ...config, thinkingMode: record.baseMode, reasoningEffort: record.baseEffort }
}

function baseThinkingPatch(record) {
  const patch: any = { thinkingMode: record.baseMode }
  if (record.baseEffort !== undefined) patch.reasoningEffort = record.baseEffort
  return patch
}

export function createComputeState(config: any = {}, turn = 0) {
  const configured = thinkingLevel(config)
  const requested = String(config.computePolicyInitial ?? 'low')
  const initial = configured === 'off' ? 'off' : configured === 'auto'
    ? (LEVELS.includes(requested) ? requested : 'low')
    : configured
  return {
    enabled: config.computePolicy === true,
    turn,
    initial,
    level: initial,
    appliedLevel: null,
    reason: 'cheap-first',
    signals: { inputErrors: 0, editFailures: 0, testFailures: 0, otherFailures: 0, repeatedFailures: 0, files: [] },
  }
}

export function noteComputeSignal(state, { name = '', ok = false, blockedBy = null, command = '', file = '', repeatedFailures = 0 }: any = {}) {
  if (!state?.enabled) return state
  const signals = { ...state.signals, files: [...state.signals.files] }
  if (ok && (name === 'Write' || name === 'Edit') && file && !signals.files.includes(file)) signals.files.push(file)
  if (!ok) {
    if (blockedBy === 'input_error') signals.inputErrors += 1
    else if (name === 'Edit') signals.editFailures += 1
    else if (name === 'Bash') {
      // 只有带测试/验证意图的 Bash 失败才按测试失败加权；ls 路径打错等普通 Bash 失败按普通失败计。
      if (isVerificationCommand(String(command))) signals.testFailures += 1
      else signals.otherFailures += 1
    } else signals.otherFailures += 1
    // repeatedFailures 接收调用方同命令累计失败次数（turnFailures 自增后传入，首次为 1）；raisedLevel 减 1 只惩罚额外重复。
    signals.repeatedFailures = Math.max(signals.repeatedFailures, Number(repeatedFailures) || 0)
  }
  const level = state.initial === 'off' ? 'off' : raisedLevel(state.initial, signals)
  return {
    ...state,
    level,
    reason: level === state.level ? state.reason : `${name} failure/complexity signals escalated reasoning`,
    signals,
  }
}

export function noteAgentComputeSignal(agent, event) {
  const { record } = thinkingBaseFor(agent)
  const cached = STATES.get(agent)
  // 跨轮信号不串用上一轮缓存（如后台工具晚返回时）：为当前 turn 重建干净状态再累加本次信号。
  const baseState = cached?.turn === agent.turn ? cached : createComputeState(policyConfigView(agent.config ?? {}, record), agent.turn)
  const next = noteComputeSignal(baseState, event)
  STATES.set(agent, next)
  return next
}

export function prepareComputePolicy(agent) {
  const { record, externalChange } = thinkingBaseFor(agent)
  if (agent.config?.computePolicy !== true) {
    // 关闭策略时若当前配置仍是策略上次写入的补丁，恢复用户原始 thinkingMode / reasoningEffort。
    if (record.patched && configMatchesPatch(agent.config, record.lastPatch)) {
      Object.assign(agent.config, baseThinkingPatch(record))
      record.patched = false
      record.lastPatch = null
    }
    return { changed: false }
  }
  const cached = STATES.get(agent)
  const state = !externalChange && cached?.turn === agent.turn
    ? cached
    : createComputeState(policyConfigView(agent.config, record), agent.turn)
  if (state.appliedLevel === state.level) {
    STATES.set(agent, state)
    return { changed: false, level: state.level }
  }
  STATES.set(agent, { ...state, appliedLevel: state.level })
  const patch = thinkingPatch(state.level)
  record.lastPatch = patch
  record.patched = true
  return {
    changed: true,
    level: state.level,
    reason: state.reason,
    patch,
    signals: { ...state.signals, files: state.signals.files.length },
  }
}
