
// Task 与 Route 共用同一份紧凑证据轨迹：子代理没有自己的会话，
// 父账本必须能回答它调用过什么、结果如何、是否写了文件。
export function createSubagentTrace(summarize?) {
  const trace = []
  const byId = new Map()
  const describe = summarize ?? ((name, input: any = {}) => {
    const value = input.file_path ?? input.command ?? input.pattern ?? JSON.stringify(input ?? {})
    return String(value ?? '').slice(0, 160)
  })
  return {
    trace,
    sink(event, data) {
      if (event === 'tool_call') {
        const entry = {
          round: data.round,
          name: data.name,
          arg: String(describe(data.name, data.input) ?? '').trim(),
          ok: null,
        }
        byId.set(data.id, entry)
        trace.push(entry)
        return
      }
      if (event !== 'tool_result') return
      const entry = byId.get(data.id)
      if (!entry) return
      entry.ok = data.ok
      entry.blockedBy = data.blockedBy ?? null
      entry.preview = data.preview ?? null
      entry.wrote = data.ok === true && (data.name === 'Write' || data.name === 'Edit')
    },
  }
}
