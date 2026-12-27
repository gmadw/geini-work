// 文本与编码工具：diff / hash / encode / regex / count。
// 复用 core/diff.ts 的行级 diff（平台无关、零依赖），不重复实现算法。

import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { unifiedPatch } from '../core/diff.ts'
import { estimateTokens } from '../core/compact.ts'
import { startServer, defineTool, text } from './_lib/server.mts'
import { APP_VERSION } from '../src/version.ts'
import { requireString, optionalString, optionalInt, optionalBool, resolveInside } from './_lib/args.mts'

const MAX_INPUT = 1_000_000
const ALGORITHMS = ['md5', 'sha1', 'sha256', 'sha512']

async function readSource(args, key) {
  if (typeof args?.[key] === 'string') return args[key]
  const file = args?.[`${key}File`]
  if (typeof file === 'string' && file) {
    const target = resolveInside(process.cwd(), file)
    return readFile(target, 'utf8')
  }
  throw new Error(`需要提供 "${key}"（直接给文本）或 "${key}File"（给工作区内的文件路径）`)
}

const tools = [
  defineTool({
    name: 'diff',
    description: '两段文本（或两个文件）的 unified diff。改配置、比对版本时比人肉比对可靠。',
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'string', description: '改动前文本' },
        after: { type: 'string', description: '改动后文本' },
        beforeFile: { type: 'string', description: '或：改动前文件路径（工作区内）' },
        afterFile: { type: 'string', description: '或：改动后文件路径（工作区内）' },
        label: { type: 'string', description: 'diff 头里的文件名' },
        context: { type: 'integer', description: '上下文行数，默认 3' },
      },
      required: ['after'],
    },
    run: async args => {
      const before = await readSource(args, 'before').catch(() => '')
      const after = await readSource(args, 'after')
      const context = optionalInt(args, 'context', 3, { min: 0, max: 50 })
      const label = optionalString(args, 'label', 'text')
      const patch = unifiedPatch(label, before, after, { context })
      return text(patch || '(no differences)')
    },
  }),

  defineTool({
    name: 'hash',
    description: '计算文本或文件的摘要（md5/sha1/sha256/sha512）。用于校验下载物、比对内容是否一致。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要计算摘要的文本' },
        file: { type: 'string', description: '或：工作区内的文件路径' },
        algorithm: { type: 'string', description: '默认 sha256' },
      },
    },
    run: async args => {
      const algorithm = (optionalString(args, 'algorithm', 'sha256') || 'sha256').toLowerCase()
      if (!ALGORITHMS.includes(algorithm)) {
        throw new Error(`不支持的算法 ${algorithm}，可选：${ALGORITHMS.join(', ')}`)
      }
      const buffer = typeof args?.file === 'string' && args.file
        ? await readFile(resolveInside(process.cwd(), args.file))
        : Buffer.from(requireString(args, 'text', { max: MAX_INPUT }), 'utf8')
      return text(`${algorithm}  ${createHash(algorithm).update(buffer).digest('hex')}`)
    },
  }),

  defineTool({
    name: 'encode',
    description: '编码/解码：base64、hex、url、json-escape。排查乱码、构造 URL 参数、手写 JSON 字符串时用。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '输入文本' },
        scheme: { type: 'string', description: 'base64 | hex | url | json-escape' },
        decode: { type: 'boolean', description: 'true 表示反向解码' },
      },
      required: ['text', 'scheme'],
    },
    run: async args => {
      const raw = requireString(args, 'text', { max: MAX_INPUT })
      const scheme = requireString(args, 'scheme').toLowerCase()
      const decode = optionalBool(args, 'decode')
      switch (scheme) {
        case 'base64':
          return text(decode ? Buffer.from(raw, 'base64').toString('utf8') : Buffer.from(raw, 'utf8').toString('base64'))
        case 'hex':
          return text(decode ? Buffer.from(raw, 'hex').toString('utf8') : Buffer.from(raw, 'utf8').toString('hex'))
        case 'url':
          return text(decode ? decodeURIComponent(raw) : encodeURIComponent(raw))
        case 'json-escape':
          return text(decode ? JSON.parse(`"${raw}"`) : JSON.stringify(raw).slice(1, -1))
        default:
          throw new Error(`不支持的 scheme ${scheme}，可选：base64, hex, url, json-escape`)
      }
    },
  }),

  defineTool({
    name: 'regex',
    description: '在文本里跑正则并返回匹配位置与分组。验证正则写法、抽取结构化片段时用，避免模型自己写脚本试。',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '正则表达式（不含两侧斜杠）' },
        text: { type: 'string', description: '被搜索的文本' },
        flags: { type: 'string', description: '默认 g；可加 i、m、s、u' },
        limit: { type: 'integer', description: '最多返回多少个匹配，默认 50，最大 500' },
      },
      required: ['pattern', 'text'],
    },
    run: async args => {
      const pattern = requireString(args, 'pattern', { max: 2000 })
      const source = requireString(args, 'text', { max: MAX_INPUT })
      const flags = optionalString(args, 'flags', 'g')
      const limit = optionalInt(args, 'limit', 50, { min: 1, max: 500 })
      let expression
      try {
        expression = new RegExp(pattern, flags.includes('g') ? flags : `${flags}g`)
      } catch (error) {
        throw new Error(`正则无效：${error.message}`)
      }
      const rows = []
      for (const match of source.matchAll(expression)) {
        if (rows.length >= limit) break
        const groups = match.slice(1).map(group => (group === undefined ? null : group))
        rows.push({ index: match.index, match: match[0], groups })
      }
      if (rows.length === 0) return text('(no matches)')
      return text(rows.map(row => `${row.index}: ${JSON.stringify(row.match)}${row.groups.length ? `  groups=${JSON.stringify(row.groups)}` : ''}`).join('\n'))
    },
  }),

  defineTool({
    name: 'count',
    description: '统计文本或文件的行数、词数、字符数、UTF-8 字节数与估算 token 数。写文档、评估上下文占用时用。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '文本' },
        file: { type: 'string', description: '或：工作区内的文件路径' },
      },
    },
    run: async args => {
      const raw = typeof args?.file === 'string' && args.file
        ? await readFile(resolveInside(process.cwd(), args.file), 'utf8')
        : requireString(args, 'text', { max: MAX_INPUT })
      const lines = raw === '' ? 0 : raw.split(/\r?\n/).length - (raw.endsWith('\n') ? 1 : 0)
      const words = raw.trim() ? raw.trim().split(/\s+/).length : 0
      return text(
        [
          `chars: ${raw.length}`,
          `bytes: ${Buffer.byteLength(raw, 'utf8')}`,
          `lines: ${lines}`,
          `words: ${words}`,
          `tokens(≈): ${estimateTokens(raw)}`,
        ].join('\n'),
      )
    },
  }),

  defineTool({
    name: 'uuid',
    description: '生成 UUID v4。写测试夹具、造唯一 id 时用。',
    inputSchema: {
      type: 'object',
      properties: { count: { type: 'integer', description: '个数，默认 1，最大 100' } },
    },
    run: async args => {
      const count = optionalInt(args, 'count', 1, { min: 1, max: 100 })
      return text(Array.from({ length: count }, () => randomUUID()).join('\n'))
    },
  }),
]

startServer({ name: 'geini-text', version: APP_VERSION || '0.0.0', tools })
