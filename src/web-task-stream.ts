// Web 任务 SSE 的帧缓冲、增量重放游标与慢消费者保护。
// 把纯逻辑（帧合并/环形淘汰/精确切片/背压判定）与 HTTP 响应写出分开，便于无 DOM 单测。

import { WEB_EVENTS as E, sseFrame } from '../core/protocol.ts'
import { HttpError } from './http-utils.ts'

// 单连接最多积压 8 MiB：正常 2 万帧回放远低于此值；超出即判定为不回读的慢消费者并断开（不杀任务）。
export const MAX_SSE_BUFFER_BYTES = 8 * 1024 * 1024
// 单个任务并发 SSE 订阅上限：防止无界订阅表拖垮内存，浏览器多标签正常使用远低于此值。
export const MAX_TASK_SUBSCRIBERS = 64

const PARTS = Symbol('webTextParts')

function attachParts(frame, parts) {
  Object.defineProperty(frame, PARTS, { value: parts, writable: true, configurable: true, enumerable: false })
  return frame
}

function frameEndSeq(frame) {
  return frame?.[PARTS]?.length ? frame[PARTS][frame[PARTS].length - 1].seq : frame.seq
}

// since 查询参数优先；缺省时回落到 SSE 标准 Last-Event-ID 请求头（供原生 EventSource/标准客户端断线续传）。
export function parseReplayCursor(url, req) {
  if (url.searchParams.has('since')) {
    const raw = url.searchParams.get('since')
    if (raw === '' || raw === null) return 0
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value < 0) throw new HttpError(400, 'since must be a non-negative integer')
    return value
  }
  const header = req?.headers?.['last-event-id']
  if (header === undefined || header === '') return 0
  const value = Number(String(header).trim())
  // Last-Event-ID 在 SSE 规范里是不透明字符串：非数字或负数说明不属于本游标序列，从头重放而不是报错。
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

// 记录一个逻辑事件并返回它的游标 seq：TEXT 合并进上一帧文本以省帧数，但每个分片各记自己的 seq 供精确切片；
// 非合并帧超过上限时淘汰最老帧（真环形缓冲）并累计 droppedUpToSeq，绝不冻结缓冲把后续确认请求挡在外面。
export function recordTaskEvent(task, event, data, maxFrames = 20_000, { mergeText = true } = {}) {
  task.seq = (task.seq ?? 0) + 1
  const seq = task.seq
  const last = task.frames[task.frames.length - 1]
  if (mergeText && event === E.TEXT && last?.event === E.TEXT) {
    const prevText = last.data.text
    last.data.text = prevText + data.text
    const parts = last[PARTS] ?? [{ seq: last.seq, text: prevText }]
    parts.push({ seq, text: data.text })
    attachParts(last, parts)
    return seq
  }
  const limit = Number.isFinite(maxFrames) && maxFrames > 0 ? Math.floor(maxFrames) : 20_000
  while (task.frames.length >= limit) {
    const dropped = task.frames.shift()
    task.droppedUpToSeq = Math.max(task.droppedUpToSeq ?? 0, frameEndSeq(dropped))
    task.truncated = true
  }
  const frame = { seq, event, data: { ...data } }
  if (event === E.TEXT) attachParts(frame, [{ seq, text: data.text }])
  task.frames.push(frame)
  return seq
}

// 把仍挂在 task.pending 里、但在重放片段里尚未以「未结束」出现的权限/提问补到末尾，保证刷新或断线重连必能作答。
function appendOpenPending(items, task, pendingEvent = E.PERMISSION, questionEvent = E.QUESTION, pendingEndEvent = E.PENDING_END) {
  const openIds = new Set()
  for (const item of items) {
    if (item.event === pendingEvent || item.event === questionEvent) openIds.add(item.data?.id)
    else if (item.event === pendingEndEvent) openIds.delete(item.data?.id)
  }
  for (const [id, entry] of task.pending ?? []) {
    if (openIds.has(id) || typeof entry?.resolve !== 'function') continue
    items.push({
      event: entry.kind === 'question' ? questionEvent : pendingEvent,
      data: entry.data ?? { id },
      id: task.seq,
    })
  }
  return items
}

// 生成 since 之后的 SSE 回放序列：合并过的 TEXT 只补发未消费分片（不重发已收前缀、不漏后段文本）。
export function buildTaskReplayItems(task, since, { includeGap = true } = {}) {
  const items = []
  const droppedUpTo = task.droppedUpToSeq ?? 0
  if (includeGap && task.truncated && since < droppedUpTo) {
    items.push({
      event: E.TRUNCATED,
      data: { sessionId: task.id, truncated: true, droppedUpToSeq: droppedUpTo, seq: task.seq },
      id: undefined,
    })
  }
  for (const frame of task.frames) {
    if (frameEndSeq(frame) <= since) continue
    if (frame.event === E.DONE) continue
    if (frame.event === E.TEXT && frame[PARTS]?.length) {
      for (const part of frame[PARTS]) {
        if (part.seq > since) items.push({ event: E.TEXT, data: { ...frame.data, text: part.text }, id: part.seq })
      }
    } else {
      items.push({ event: frame.event, data: frame.data, id: frameEndSeq(frame) })
    }
  }
  return appendOpenPending(items, task)
}

// 快照接口（/api/task 与 /api/resume）用的普通可 JSON 序列化帧列表（含结束时的 done，供前端收起旧确认卡）。
export function taskSnapshotFrames(task) {
  const items = task.frames.map(frame => ({ seq: frame.seq, event: frame.event, data: frame.data }))
  return appendOpenPending(items, task)
}

// 慢消费者保护：写之前先看积压字节，超限立即销毁连接并返回 false（调用方负责从订阅表摘除），绝不无限堆积内存。
export function writeSseChunk(res, text, maxBytes = MAX_SSE_BUFFER_BYTES) {
  if (!res || res.writableEnded || res.destroyed) return false
  if ((res.writableLength ?? 0) > maxBytes) {
    try {
      res.destroy?.()
    } catch {
      // 销毁已关闭的 socket 失败无需再处理，连接本来就断了。
    }
    return false
  }
  try {
    res.write(text)
    return true
  } catch {
    try {
      res.destroy?.()
    } catch {
      // 同上：写出失败时连接已不可用。
    }
    return false
  }
}

export function writeSseEvent(res, event, data, id = undefined, maxBytes = MAX_SSE_BUFFER_BYTES) {
  return writeSseChunk(res, sseFrame(event, data, id), maxBytes)
}

export function streamTaskHeaders(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.flushHeaders?.()
}

export function assertSubscriberSlot(task, maxSubscribers = MAX_TASK_SUBSCRIBERS) {
  if (task.subscribers.size >= maxSubscribers) throw new HttpError(429, 'too many SSE subscribers for this task')
}

export function handleTaskEventsStream(req, res, url, task, defaultSessionId) {
  const since = parseReplayCursor(url, req)
  const id = task?.id ?? String(url.searchParams.get('id') ?? defaultSessionId)
  if (!task) {
    streamTaskHeaders(res)
    writeSseEvent(res, E.DONE, { ok: false, missing: true, sessionId: id })
    if (!res.writableEnded) res.end()
    return
  }
  if (task.busy) assertSubscriberSlot(task)
  streamTaskHeaders(res)
  for (const item of buildTaskReplayItems(task, since)) {
    if (!writeSseEvent(res, item.event, item.data, item.id)) {
      if (!res.writableEnded) res.end()
      return
    }
  }
  if (!task.busy) {
    const lastDone = [...(task.frames ?? [])].reverse().find(frame => frame.event === E.DONE)
    writeSseEvent(res, E.DONE, { ...(lastDone?.data ?? { ok: !task.failed }), sessionId: task.id, replayed: true }, task.seq)
    if (!res.writableEnded) res.end()
    return
  }
  task.subscribers.set(res, true)
  res.once('close', () => task.subscribers.delete(res))
}
