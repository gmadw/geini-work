import readline from 'node:readline/promises'
import { emitKeypressEvents } from 'node:readline'
import { readFile } from 'node:fs/promises'
import {
  CONFIG_FILE,
  DEFAULT_BASE_URLS,
  DEFAULTS,
  PROVIDERS,
  THINKING_MODES,
  REASONING_EFFORTS,
  loadConfig,
  saveConfig,
  restoreUserConfig,
  redactConfig,
} from './config.ts'
import { probeModel } from './model-probe.ts'
import { registerConfigModel } from './model-registry.ts'
import { localWindowPresetPatch, recommendLocalWindow, providerCapabilityWarnings } from '../core/aci-config.ts'

function isLocalEndpoint(baseUrl) {
  try {
    const host = new URL(String(baseUrl ?? '')).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
  } catch {
    return false
  }
}

function expandLocalPresetInPatch(patch) {
  if (patch.localWindowPreset === undefined) return patch
  const raw = String(patch.localWindowPreset ?? '').trim().toLowerCase()
  if (!raw || raw === 'off' || raw === 'none') return { ...patch, localWindowPreset: '' }
  return { ...localWindowPresetPatch(raw), ...patch }
}

function printConfigWarnings(config) {
  for (const warning of providerCapabilityWarnings(config)) process.stderr.write(`[config 提醒] ${warning}\n`)
}

// 这些字段一改，config.json 里的当前模型或它的运行参数就变了，models.json 必须跟着同步。
const MODEL_PATCH_KEYS = [
  'provider', 'baseUrl', 'apiKey', 'model',
  'maxContextTokens', 'maxTokens',
  'thinkingMode', 'reasoningEffort', 'thinkingBudgetTokens', 'pricing',
]

function touchesModel(patch) {
  return MODEL_PATCH_KEYS.some(key => patch[key] !== undefined)
}

// 终端 config 与 /model、Web 面板共用一份登记表：只写 config.json 的模型没有目录，
// 之后 /models 切到别的模型时会被覆盖掉，用户就再也切不回来。
async function syncModelRegistry(saved, patch) {
  if (!touchesModel(patch)) return null
  const config = { ...DEFAULTS, ...saved }
  // 只有模型身份字段（协议 / 端点 / 密钥 / 模型）变了才允许新建条目；
  // 单改长度或思考档位时只更新已登记的同一模型。
  const identity = ['provider', 'baseUrl', 'apiKey', 'model'].some(key => patch[key] !== undefined)
  try {
    return await registerConfigModel(config, { create: identity })
  } catch (error) {
    throw new Error(
      `配置已写入 ${CONFIG_FILE}，但同步模型登记表失败：${error.message}。` +
      '请检查该文件后重新运行 geini config。',
    )
  }
}

function reportRegistry(result) {
  if (!result) return
  const verb = result.added ? 'added to' : 'updated in'
  process.stdout.write(`Model ${verb} ${result.file}: ${result.entry.name}\n`)
}

export function parseConfigValue(raw) {
  const value = String(raw).trim()
  if (!value) return ''
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function parseSet(raw) {
  const index = String(raw).indexOf('=')
  if (index <= 0) throw new Error('--set needs key=value')
  const key = raw.slice(0, index).trim()
  if (!key) throw new Error('--set needs a non-empty key')
  return { [key]: parseConfigValue(raw.slice(index + 1)) }
}

async function askText(question, defaultValue = '') {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    const suffix = defaultValue ? ` [${defaultValue}]` : ''
    const answer = (await rl.question(`${question}${suffix} > `)).trim()
    return answer || defaultValue
  } finally {
    rl.close()
  }
}

async function askSecret(question, current = '') {
  const hint = current ? ' (Enter keeps current key)' : ''
  process.stdout.write(`${question}${hint} > `)
  const wasRaw = Boolean(process.stdin.isRaw)
  const wasPaused = process.stdin.isPaused()
  process.stdin.setRawMode(true)
  process.stdin.resume()
  emitKeypressEvents(process.stdin)

  return new Promise((resolve, reject) => {
    let value = ''
    const onKey = (str, key: any = {}) => {
      if (key.name === 'return' || key.name === 'enter') {
        cleanup()
        process.stdout.write('\n')
        resolve(value || current)
      } else if (key.name === 'backspace') {
        const chars = Array.from(value)
        chars.pop()
        value = chars.join('')
        process.stdout.write('\b \b')
      } else if (key.ctrl && key.name === 'c') {
        cleanup()
        process.stdout.write('\n')
        reject(new Error('Configuration cancelled'))
      } else if (str && !key.ctrl && !key.meta) {
        for (const char of str) {
          if (char >= ' ' && char !== '\x7f') {
            value += char
            process.stdout.write('*')
          }
        }
      }
    }
    const cleanup = () => {
      process.stdin.off('keypress', onKey)
      process.stdin.setRawMode(wasRaw)
      if (wasPaused) process.stdin.pause()
    }
    process.stdin.on('keypress', onKey)
  })
}

async function choose(question, choices, defaultValue) {
  const labels = choices.map((choice, index) => `${index + 1}) ${choice}`).join('  ')
  process.stdout.write(`${labels}\n`)
  const answer = await askText(question, defaultValue)
  const byNumber = choices[Number(answer) - 1]
  if (byNumber) return byNumber
  if (choices.includes(answer)) return answer
  throw new Error(`Choose one of: ${choices.join(', ')}`)
}

export async function runConfigWizard({ current, input = process.stdin, output = process.stdout }: any = {}) {
  if (!input.isTTY || !output.isTTY) throw new Error('Interactive config requires a TTY; use config options instead.')
  const config = current ?? await loadConfig()
  const provider = await choose('Protocol', PROVIDERS, config.provider)
  const sameProvider = provider === config.provider
  const baseUrl = await askText('Base URL', sameProvider ? config.baseUrl : DEFAULT_BASE_URLS[provider])
  const apiKey = await askSecret('API key', sameProvider ? config.apiKey : '')
  const model = await askText('Model ID', sameProvider ? config.model : '')

  const detected = await probeModel({ provider, baseUrl, apiKey, model })
  if (detected.maxContextTokens || detected.thinkingMode) {
    const facts = []
    if (detected.maxContextTokens) facts.push(`context=${detected.maxContextTokens}`)
    if (detected.thinkingMode) facts.push(`thinking=${detected.thinkingMode}`)
    process.stdout.write(`Detected ${facts.join(', ')} from ${detected.source}.\n`)
  } else {
    process.stdout.write('Model metadata unavailable; context length and thinking mode can be set manually.\n')
  }

  const contextDefault = detected.maxContextTokens ?? (sameProvider ? config.maxContextTokens : 128000)
  const maxContextTokens = Number(await askText('Context length (tokens)', String(contextDefault)))
  if (!Number.isInteger(maxContextTokens) || maxContextTokens <= 0) throw new Error('上下文长度必须是严格为正的整数')
  // 向导不问 maxTokens：小窗口必须同步收紧输出预留与压缩阈值，否则旧配置的 64k maxTokens 会把阈值/窗口关系搞坏。
  const smallWindow = maxContextTokens <= 32768 ? recommendLocalWindow(maxContextTokens) : null
  const thinkingDefault = detected.thinkingMode ?? (sameProvider ? config.thinkingMode : 'auto')
  const thinkingMode = await choose('Thinking mode', THINKING_MODES, thinkingDefault)
  const reasoningEffort = thinkingMode === 'on'
    ? await choose('Reasoning effort', REASONING_EFFORTS, sameProvider ? config.reasoningEffort : 'medium')
    : sameProvider ? config.reasoningEffort : 'medium'
  const budgetDefault = sameProvider ? Number(config.thinkingBudgetTokens) || 0 : 0
  const budgetRaw = thinkingMode === 'on'
    ? await askText('Thinking budget (tokens, optional; blank = model default)', budgetDefault > 0 ? String(budgetDefault) : '')
    : budgetDefault > 0 ? String(budgetDefault) : ''
  const thinkingBudgetTokens = String(budgetRaw ?? '').trim() === '' ? 0 : Number(budgetRaw)
  if (!Number.isInteger(thinkingBudgetTokens) || thinkingBudgetTokens < 0) {
    throw new Error('思考预算必须是非负整数（0 表示不指定固定预算）')
  }

  const patch = {
    provider,
    baseUrl,
    apiKey,
    model,
    maxContextTokens: Math.floor(maxContextTokens),
    thinkingMode,
    reasoningEffort,
    thinkingBudgetTokens: Math.floor(thinkingBudgetTokens),
    ...(smallWindow ? {
      maxTokens: smallWindow.patch.maxTokens,
      compactThresholdRatio: smallWindow.patch.compactThresholdRatio,
      postTurnCompactRatio: smallWindow.patch.postTurnCompactRatio,
      promptProfile: smallWindow.patch.promptProfile,
      toolProfile: smallWindow.patch.toolProfile,
    } : {}),
  }
  const confirmed = await askText('Save configuration? (Y/n)', 'y')
  if (confirmed.toLowerCase() === 'n') {
    process.stdout.write('Configuration unchanged.\n')
    return null
  }
  return saveAndSync(patch)
}

function configPatchFrom(opts, current) {
  const patch: any = {}
  if (opts.provider !== undefined) patch.provider = opts.provider
  if (opts.baseUrl !== undefined) patch.baseUrl = opts.baseUrl
  if (opts.apiKey !== undefined) patch.apiKey = opts.apiKey
  if (opts.model !== undefined) patch.model = opts.model
  if (opts.maxContextTokens !== undefined) patch.maxContextTokens = opts.maxContextTokens
  if (opts.thinkingMode !== undefined) patch.thinkingMode = opts.thinkingMode
  if (opts.reasoningEffort !== undefined) patch.reasoningEffort = opts.reasoningEffort
  if (opts.thinkingBudgetTokens !== undefined) patch.thinkingBudgetTokens = opts.thinkingBudgetTokens
  if (opts.tui !== undefined) patch.tui = opts.tui
  if (opts.localWindowPreset !== undefined) Object.assign(patch, localWindowPresetPatch(String(opts.localWindowPreset)))
  if (opts.maxTokens !== undefined) patch.maxTokens = opts.maxTokens
  if (opts.promptProfile !== undefined) patch.promptProfile = opts.promptProfile
  if (opts.toolProfile !== undefined) patch.toolProfile = opts.toolProfile
  if (opts.selfCorrectionMode !== undefined) patch.selfCorrectionMode = opts.selfCorrectionMode
  if (opts.workingMemoryMode !== undefined) patch.workingMemoryMode = opts.workingMemoryMode
  if (patch.provider && patch.baseUrl === undefined) patch.baseUrl = DEFAULT_BASE_URLS[patch.provider]
  return patch
}

async function saveAndSync(patch) {
  const backupRaw = await readFile(CONFIG_FILE, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const saved = await saveConfig(patch)
  try {
    const registry = await syncModelRegistry(saved, patch)
    return { saved, registry }
  } catch (error) {
    // 回滚失败时给出明确提示，不覆盖原始同步错误。
    let rolledBack = true
    await restoreUserConfig(backupRaw).catch(() => {
      rolledBack = false
    })
    throw new Error(rolledBack
      ? `同步模型登记表失败，已回滚 config.json 到修改前内容：${error.message}`
      : `同步模型登记表失败，且回滚 config.json 失败，请手工检查 ${CONFIG_FILE}：${error.message}`)
  }
}

export async function runConfigCommand(opts) {
  if (opts.set) {
    const patch = expandLocalPresetInPatch(parseSet(opts.set))
    const { saved, registry } = await saveAndSync(patch)
    process.stdout.write(`Set configuration in ${CONFIG_FILE}\n`)
    process.stdout.write(JSON.stringify(redactConfig(saved), null, 2) + '\n')
    reportRegistry(registry)
    printConfigWarnings(saved)
    return 0
  }

  const current = await loadConfig()
  const patch: any = configPatchFrom(opts, current)
  if (Object.keys(patch).length === 0) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const result = await runConfigWizard({ current })
      if (result) {
        process.stdout.write(`Configuration saved to ${CONFIG_FILE}\n`)
        reportRegistry(result.registry)
      }
    } else {
      process.stdout.write(`Config file: ${CONFIG_FILE}\n`)
      process.stdout.write(JSON.stringify(redactConfig(current), null, 2) + '\n')
    }
    return 0
  }

  if (patch.maxContextTokens === undefined && (patch.model || patch.provider || patch.baseUrl)) {
    const candidate = { ...current, ...patch }
    // 本地 Ollama/vLLM/llama.cpp 默认无 apiKey：也必须探测实际上下文窗口，否则落到 102.4 万默认上限首轮必溢出。
    if (candidate.apiKey || isLocalEndpoint(candidate.baseUrl)) {
      const detected = await probeModel(candidate)
      if (detected.maxContextTokens) {
        patch.maxContextTokens = detected.maxContextTokens
        // 小窗口模型同时补齐 maxTokens 预留与 compact 提示/工具表（显式传过的字段不覆盖）。
        const rec = Number(detected.maxContextTokens) <= 32768 ? recommendLocalWindow(detected.maxContextTokens) : null
        if (rec) {
          if (patch.maxTokens === undefined) patch.maxTokens = rec.patch.maxTokens
          if (patch.compactThresholdRatio === undefined) patch.compactThresholdRatio = rec.patch.compactThresholdRatio
          if (patch.postTurnCompactRatio === undefined) patch.postTurnCompactRatio = rec.patch.postTurnCompactRatio
          if (Number(detected.maxContextTokens) <= 16384) {
            if (patch.promptProfile === undefined) patch.promptProfile = rec.patch.promptProfile
            if (patch.toolProfile === undefined) patch.toolProfile = rec.patch.toolProfile
          }
        }
      }
      if (detected.thinkingMode && patch.thinkingMode === undefined) patch.thinkingMode = detected.thinkingMode
    }
  }
  const { saved, registry } = await saveAndSync(expandLocalPresetInPatch(patch))
  process.stdout.write(`Configuration saved to ${CONFIG_FILE}\n`)
  process.stdout.write(JSON.stringify(redactConfig(saved), null, 2) + '\n')
  reportRegistry(registry)
  printConfigWarnings(saved)
  return 0
}
