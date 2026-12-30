// 会话封存段（zstd）的流式逐行读取：供透明读取与 Recall 扫描复用，内存不随段大小增长。
import { createReadStream } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { createZstdDecompress } from 'node:zlib'

export async function* streamSegmentLines(file: string) {
// 流式解压 zstd 段并逐行产出：调用方提前 return 时会销毁底层流，内存不随段大小增长。
  const source = createReadStream(file)
  const unzip = createZstdDecompress()
  source.on('error', error => unzip.destroy(error))
  const decoder = new StringDecoder('utf8')
  let buffered = ''
  try {
    for await (const chunk of source.pipe(unzip)) {
      buffered += decoder.write(chunk)
      let idx = buffered.indexOf('\n')
      while (idx >= 0) {
        yield buffered.slice(0, idx)
        buffered = buffered.slice(idx + 1)
        idx = buffered.indexOf('\n')
      }
    }
    buffered += decoder.end()
    if (buffered.length) yield buffered
  } finally {
    source.destroy()
    unzip.destroy()
  }
}

export async function findLineInSegment(file, localLine) {
  let current = 1
  for await (const line of streamSegmentLines(file)) {
    if (current === localLine) return line
    current += 1
  }
  return null
}
