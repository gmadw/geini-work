export async function* sseMessages(body, { signal }: any = {}) {
  if (!body) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const parse = raw => {
    const lines = raw.replace(/\r\n/g, '\n').split('\n')
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() ?? 'message'
    const data = lines
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
    return data ? { event, data } : null
  }

  try {
    while (true) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Operation aborted', 'AbortError')
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let boundary
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)[0]
        const message = parse(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + separator.length)
        if (message) yield message
      }
    }
    const tail = parse(buffer)
    if (tail) yield tail
  } finally {
    try {
      await reader.cancel()
    } catch {
    }
    reader.releaseLock()
  }
}
