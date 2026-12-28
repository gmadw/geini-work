// AI生成
import { thinkingLevel, thinkingPatch } from './thinking.ts'

const LEVELS = ['low', 'medium', 'high', 'max']
const STATES = new WeakMap()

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

export function noteComputeSignal(state, { name = '', ok = false, blockedBy = null, file = '', repeatedFailures = 0 }: any = {}) {
  if (!state?.enabled) return state
  const signals = { ...state.signals, files: [...state.signals.files] }
  if (ok && (name === 'Write' || name === 'Edit') && file && !signals.files.includes(file)) signals.files.push(file)
  if (!ok) {
    if (blockedBy === 'input_error') signals.inputErrors += 1
    else if (name === 'Edit') signals.editFailures += 1
    else if (name === 'Bash') signals.testFailures += 1
    else signals.otherFailures += 1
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
  const state = STATES.get(agent) ?? createComputeState(agent.config, agent.turn)
  const next = noteComputeSignal(state, event)
  STATES.set(agent, next)
  return next
}

export function prepareComputePolicy(agent) {
  if (agent.config?.computePolicy !== true) return { changed: false }
  const cached = STATES.get(agent)
  const state = cached?.turn === agent.turn ? cached : createComputeState(agent.config, agent.turn)
  if (state.appliedLevel === state.level) {
    STATES.set(agent, state)
    return { changed: false, level: state.level }
  }
  STATES.set(agent, { ...state, appliedLevel: state.level })
  return {
    changed: true,
    level: state.level,
    reason: state.reason,
    patch: thinkingPatch(state.level),
    signals: { ...state.signals, files: state.signals.files.length },
  }
}
