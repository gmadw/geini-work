// F005 压缩网关的 Node 适配：按档位与本轮累计预算压缩工具结果，超预算时把完整（已脱敏）正文
// 落到会话产物目录 outputs/o<N>.txt，并发放稳定短句柄供 OutputFetch 分页回取。
// 无 artifactsDir（如无会话的子代理宿主）时退化为原地压缩：不产句柄、不报错。

import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { estimateTokens } from '../core/compact.ts'
import {
  GATEWAY_DEFAULTS,
  compressToolOutput,
  emptyResultHint,
  isEmptySearchText,
  outputHandleFooter,
} from '../core/retrieval-gateway.ts'
import { WORKING_MEMORY_TIERS } from '../core/working-memory.ts'
import { atomicWriteJson, atomicWriteText, queueFileOperation } from './atomic-json.ts'

const HANDLE_RE = /^o\d+$/

function handleNum(handle) {
  return Number(String(handle).slice(1))
}

function missingHandleError(handle) {
  return new Error(`输出句柄 ${handle} 不存在或已失效（会话产物目录里没有它）；重新执行原工具调用，或用 Read 直接读原文件`)
}

export function createRetrievalGateway({ artifactsDir = null, knobs = null, logLedger = null }: any = {}) {
  const effectiveKnobs = knobs ?? WORKING_MEMORY_TIERS.standard
  const minBudget = GATEWAY_DEFAULTS.minBudgetTokens
  const toolLimit = Math.max(minBudget, Number(effectiveKnobs.toolOutputTokens) || 1500)
  const roundLimit = Math.max(minBudget, Number(effectiveKnobs.roundEvidenceTokens) || 1200)
  const outDir = artifactsDir ? path.join(artifactsDir, 'outputs') : null
  const indexFile = outDir ? path.join(outDir, 'index.json') : null

  let index = { next: 1, items: {} }
  let indexLoaded = false
  let roundSpentTokens = 0
  let currentRound = 0
  // 落盘失败（如只读目录）时句柄正文仍留在内存里，回取不失联，且不谎报错误。
  const memFiles = new Map()

  function mergeIndex(raw) {
    const items = { ...index.items }
    let next = index.next
    if (raw && typeof raw === 'object') {
      if (raw.items && typeof raw.items === 'object') Object.assign(items, raw.items)
      const diskNext = Math.floor(Number(raw.next) || 1)
      next = Math.max(next, diskNext)
    }
    for (const key of Object.keys(items)) {
      if (HANDLE_RE.test(key)) next = Math.max(next, handleNum(key) + 1)
    }
    index = { next, items }
  }

  async function readDiskIndex() {
    if (!indexFile) return
    try {
      mergeIndex(JSON.parse(await readFile(indexFile, 'utf8')))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 索引损坏时仍要避开磁盘上已有的 o<N>.txt 编号，防止覆盖旧句柄正文。
        try {
          const entries = await readdir(outDir)
          const recovered = {}
          for (const entry of entries) {
            const m = /^o(\d+)\.txt$/.exec(entry)
            if (!m) continue
            const h = `o${Number(m[1])}`
            recovered[h] = index.items[h] ?? { file: path.join(outDir, entry) }
            index.next = Math.max(index.next, Number(m[1]) + 1)
          }
          mergeIndex({ next: index.next, items: recovered })
        } catch {
          // 目录不存在说明还没有任何句柄文件，从 1 开始分配不会覆盖已有产物。
        }
      }
    }
  }

  async function ensureIndexLoaded() {
    if (!outDir || indexLoaded) return
    await readDiskIndex()
    indexLoaded = true
  }

  async function storeFullText({ handle, name, text, round }) {
    const file = path.join(outDir, `${handle}.txt`)
    memFiles.set(handle, text)
    index.items[handle] = { tool: name, chars: text.length, tokens: estimateTokens(text), file, round }
    try {
      await atomicWriteText(file, text)
      await atomicWriteJson(indexFile, index)
    } catch {
      // 磁盘写失败不阻断工具主链路：memFiles 已保底本会话内的句柄回取。
    }
  }

  async function compress({ name, text, round = 0 }: any = {}) {
    const r = Number.isFinite(Number(round)) ? Number(round) : 0
    if (r !== currentRound) {
      currentRound = r
      roundSpentTokens = 0
    }
    const source = String(text ?? '')
    const remaining = Math.max(minBudget, roundLimit - roundSpentTokens)
    const budgetTokens = Math.max(minBudget, Math.min(toolLimit, remaining))
    const budgetHit = remaining < toolLimit || roundSpentTokens >= roundLimit
    const out = compressToolOutput({ name, text: source, budgetTokens, minBudgetTokens: minBudget })

    let handle = null
    let finalText = out.text
    if (out.truncated) {
      if (outDir) {
        await ensureIndexLoaded()
        await queueFileOperation(indexFile, async () => {
          // 串行队列内重读磁盘索引：同一会话下并行工具或子代理可能各持有一个 gateway 实例，
          // 不重读会分到同一个 o<N> 互相覆盖正文。
          await readDiskIndex()
          handle = `o${index.next}`
          index.next += 1
          await storeFullText({ handle, name, text: source, round: r })
        })
        finalText = `${out.text}\n\n${outputHandleFooter(handle, source.length, budgetTokens)}`
      } else {
        finalText = `${out.text}\n\n[... 已压缩到 ~${budgetTokens} tokens ...]`
      }
    }

    const hint = emptyResultHint(name)
    if (hint && isEmptySearchText(name, source) && !finalText.includes(hint)) {
      finalText = `${finalText}\n${hint}`
    }

    const afterTokens = estimateTokens(finalText)
    roundSpentTokens += afterTokens
    if ((out.truncated || budgetHit) && typeof logLedger === 'function') {
      await logLedger('gateway_compress', {
        round: r,
        tool: name,
        strategy: out.strategy,
        handle,
        beforeChars: out.beforeChars,
        afterChars: finalText.length,
        beforeTokens: out.beforeTokens,
        afterTokens,
        budgetTokens,
        budgetHit,
      })
    }
    return {
      text: finalText,
      handle,
      truncated: out.truncated,
      beforeTokens: out.beforeTokens,
      afterTokens,
      budgetTokens,
      strategy: out.strategy,
      budgetHit,
    }
  }

  async function readHandle(handle, { offset = 0, limit }: any = {}) {
    const h = String(handle ?? '')
    if (!HANDLE_RE.test(h)) throw missingHandleError(h)

    let content = memFiles.get(h)
    if (content === undefined) {
      if (!outDir) throw missingHandleError(h)
      await ensureIndexLoaded()
      // 路径只由严格校验过的句柄拼出，绝不采用 index.json 里的 file 字段（防被篡改后目录穿越）。
      const file = path.join(outDir, `${h}.txt`)
      try {
        content = await readFile(file, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') throw missingHandleError(h)
        throw error
      }
      memFiles.set(h, content)
      if (!index.items[h]) index.items[h] = { tool: null, chars: content.length, tokens: estimateTokens(content), file, round: null }
      index.next = Math.max(index.next, handleNum(h) + 1)
    }

    const totalChars = content.length
    const off = Math.max(0, Math.floor(Number(offset) || 0))
    const defaultLimit = toolLimit * 4
    const maxLimit = Math.max(defaultLimit, 4000)
    const lim = Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.min(maxLimit, Math.floor(Number(limit)))
      : defaultLimit

    if (off >= totalChars) {
      return { text: `[... 已到末尾（共 ${totalChars} 字符）...]`, totalChars, nextOffset: null }
    }
    const end = Math.min(totalChars, off + lim)
    const nextOffset = end < totalChars ? end : null
    const chunk = content.slice(off, end)
    const text = nextOffset !== null
      ? `${chunk}\n\n[... 还有 ${totalChars - end} 字符未读：OutputFetch(handle="${h}", offset=${nextOffset}) ...]`
      : chunk
    return { text, totalChars, nextOffset }
  }

  function resetRound(round = 0) {
    roundSpentTokens = 0
    currentRound = Number(round) || 0
  }

  function handles() {
    return { ...index.items }
  }

  return { compress, readHandle, resetRound, handles }
}
