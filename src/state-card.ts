// F005 滚动状态卡持久化：<artifactsDir>/state-card.json，缺失/坏 JSON 一律回退空状态卡，绝不阻断会话。

import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteJson } from './atomic-json.ts'
import { createStateCardState, STATE_CARD_VERSION } from '../core/state-card.ts'

export function stateCardFilePath(artifactsDir) {
  return artifactsDir ? path.join(artifactsDir, 'state-card.json') : null
}

export async function loadStateCardState(file, { onWarn = null }: any = {}) {
  const fallback = createStateCardState()
  if (!file) return fallback
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    // 首次运行文件尚未生成（ENOENT）是正常状态；权限/IO 异常才提示调用方。
    if (error?.code !== 'ENOENT' && typeof onWarn === 'function') onWarn(`状态卡文件读取失败，已回退空状态卡：${error.message}`)
    return fallback
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('文件根节点不是 JSON 对象')
    if (parsed.version !== undefined && parsed.version !== STATE_CARD_VERSION) throw new Error(`状态卡版本 ${parsed.version} 不受支持`)
    const facts = Array.isArray(parsed.facts)
      ? parsed.facts
          .filter(item => item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim())
          .map(item => ({
            kind: String(item.kind ?? 'fact') || 'fact',
            text: item.text,
            round: Number.isFinite(Number(item.round)) ? Number(item.round) : 0,
          }))
          .slice(-30)
      : []
    return {
      version: STATE_CARD_VERSION,
      goal: typeof parsed.goal === 'string' ? parsed.goal : '',
      userIntent: typeof parsed.userIntent === 'string' ? parsed.userIntent : '',
      facts,
      round: Number.isFinite(Number(parsed.round)) ? Number(parsed.round) : 0,
    }
  } catch (error) {
    if (typeof onWarn === 'function') onWarn(`状态卡文件内容损坏，已回退空状态卡：${error.message}`)
    return fallback
  }
}

export async function saveStateCardState(file, state) {
  if (!file) return
  await mkdir(path.dirname(file), { recursive: true })
  await atomicWriteJson(file, state)
}
