// 会话格式版本：读的一方必须先知道"这一行属于哪一代"，再决定怎么解释它。
// 版本写在每个事件的 `f` 字段上，取第一条可解析事件的值；缺失即 v0（版本化之前的历史文件）。
// 只做读取期转换，绝不原地重写已经提交的文件。

export const SESSION_FORMAT_VERSION = 1

export function readSessionFormat(events = []) {
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const value = Number(event.f)
    return Number.isFinite(value) && value >= 0 ? value : 0
  }
  return 0
}

// 相邻迁移链：每一档只负责 vN → vN+1。当前 v0 → v1 只是"补上标记"，事件内容不变。
export const MIGRATIONS = {
  0: events => events,
}

export function migrateSession(events = [], { id = '', file = '' }: any = {}) {
  const from = readSessionFormat(events)
  if (from > SESSION_FORMAT_VERSION) {
    throw new Error(
      `会话 ${id || '(unknown)'} 的格式版本是 v${from}，当前程序只支持到 v${SESSION_FORMAT_VERSION}：` +
      `${file || '(unknown)'}。用更新版本的 geini 打开它，或从更早的轮次 --fork 出来。`,
    )
  }
  let current = from
  let migrated = events
  while (current < SESSION_FORMAT_VERSION) {
    const step = MIGRATIONS[current]
    if (!step) {
      throw new Error(`缺少 v${current} → v${current + 1} 的会话迁移，无法读取 ${file || id || '(unknown)'}`)
    }
    migrated = step(migrated)
    current += 1
  }
  return { version: SESSION_FORMAT_VERSION, from, events: migrated }
}

// 写入时统一打标记；v0 文件被追加时也会自然升到当前版本（内容不变，只多一个字段）。
export function stampSessionEvent(event) {
  return { ...event, f: SESSION_FORMAT_VERSION }
}
