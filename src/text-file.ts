// 文本文件读取的编码处理：浏览器/记事本/Windows PowerShell 写出的文件可能带 UTF-8 BOM
// 或 UTF-16 BOM，直接按 UTF-8 读会让 JSON.parse 与 frontmatter 识别失败。
// 只做解码与 BOM 剥离，不修改写回内容；编辑工具另行保留原文件 EOL 与 BOM。

import { readFile } from 'node:fs/promises'

const UTF8_BOM = [0xef, 0xbb, 0xbf]
const UTF16LE_BOM = [0xff, 0xfe]
const UTF16BE_BOM = [0xfe, 0xff]

function startsWith(buffer, bytes, offset = 0) {
  if (buffer.length < offset + bytes.length) return false
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[offset + index] !== bytes[index]) return false
  }
  return true
}

export function decodeBufferText(buffer, { allowUtf16 = false }: any = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '')
  if (startsWith(bytes, UTF8_BOM)) return bytes.subarray(3).toString('utf8')
  if (allowUtf16 && startsWith(bytes, UTF16LE_BOM)) {
    try {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    } catch {
      // 精简 ICU 缺解码器时退回 UTF-8，由调用方按 JSON/文本错误提示
    }
  }
  if (allowUtf16 && startsWith(bytes, UTF16BE_BOM)) {
    try {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    } catch {
      // 同上
    }
  }
  return bytes.toString('utf8')
}

export async function readTextFile(file, { allowUtf16 = false }: any = {}) {
  return decodeBufferText(await readFile(file), { allowUtf16 })
}

// 配置文件（config.json / mcp.json / hooks.json / 清单等）允许 UTF-16 输入，写回统一为 UTF-8。
export async function readJsonText(file) {
  return readTextFile(file, { allowUtf16: true })
}

// Edit/Write 的可编辑文本：只接受 UTF-8（可带 BOM），保留 BOM 标记由写回侧决定。
// UTF-16 源文件若按 UTF-8 读写会被写坏，这里显式拒绝并给出可执行的改法。
export async function readEditableText(file) {
  const bytes = await readFile(file)
  if (startsWith(bytes, UTF16LE_BOM) || startsWith(bytes, UTF16BE_BOM)) {
    throw new Error(`${file} 是 UTF-16 编码，Edit/Write 只支持 UTF-8（可带 BOM）；请先把该文件转成 UTF-8 再修改`)
  }
  const bom = startsWith(bytes, UTF8_BOM)
  return { text: (bom ? bytes.subarray(3) : bytes).toString('utf8'), bom }
}
