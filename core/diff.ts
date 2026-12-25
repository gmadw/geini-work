// 行级 diff：账本导出补丁用。纯 JS、无依赖，输出 unified diff 片段。
// 大文件（行数乘积超过上限）退化为整块替换，保证内存与耗时可预测。

const MAX_CELLS = 250_000
const CONTEXT = 3

export function splitLines(text) {
  if (text === '') return []
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  // 末尾换行不产生一条空行，否则每个文件都会多出一行“改动”。
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function diffOps(before, after) {
  const a = splitLines(before)
  const b = splitLines(after)
  const rows = a.length * b.length
  if (rows > MAX_CELLS) {
    return [
      ...a.map(line => ({ type: 'del', line })),
      ...b.map(line => ({ type: 'add', line })),
    ]
  }

  // lcs[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度
  const width = b.length + 1
  const lcs = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    }
  }

  const ops = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ type: 'equal', line: a[i] })
      i++
      j++
    } else if (j < b.length && (i >= a.length || lcs[i * width + j + 1] > lcs[(i + 1) * width + j])) {
      ops.push({ type: 'add', line: b[j] })
      j++
    } else {
      ops.push({ type: 'del', line: a[i] })
      i++
    }
  }
  return ops
}

function annotate(ops) {
  let oldNo = 1
  let newNo = 1
  return ops.map(op => {
    const row = { ...op, oldNo: null, newNo: null }
    if (op.type !== 'add') row.oldNo = oldNo++
    if (op.type !== 'del') row.newNo = newNo++
    return row
  })
}

function ranges(rows, context) {
  const changed = []
  rows.forEach((row, index) => {
    if (row.type !== 'equal') changed.push(index)
  })
  if (changed.length === 0) return []
  const groups = []
  for (const index of changed) {
    const last = groups[groups.length - 1]
    if (last && index - last[1] <= context * 2) last[1] = index
    else groups.push([index, index])
  }
  return groups.map(([start, end]) => [
    Math.max(0, start - context),
    Math.min(rows.length - 1, end + context),
  ])
}

function hunkHeader(slice) {
  const oldRows = slice.filter(row => row.type !== 'add')
  const newRows = slice.filter(row => row.type !== 'del')
  const oldStart = oldRows[0]?.oldNo ?? 0
  const newStart = newRows[0]?.newNo ?? 0
  const oldCount = oldRows.length
  const newCount = newRows.length
  return `@@ -${oldStart || 0},${oldCount} +${newStart || 0},${newCount} @@`
}

export function unifiedPatch(target, before, after, { context = CONTEXT, header = null }: any = {}) {
  const rows = annotate(diffOps(before, after))
  if (!rows.some(row => row.type !== 'equal')) return ''
  const label = header ?? target
  const lines = [`--- ${before ? `a/${label}` : '/dev/null'}`, `+++ b/${label}`]
  for (const [start, end] of ranges(rows, context)) {
    const slice = rows.slice(start, end + 1)
    lines.push(hunkHeader(slice))
    for (const row of slice) {
      lines.push(`${row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}${row.line}`)
    }
  }
  return `${lines.join('\n')}\n`
}

// 把一次 Write / Edit 工具调用还原成补丁。
// Edit 只有 old_string / new_string：行号相对这段片段，不假装知道文件里的绝对位置。
export function patchFromToolCall(tool: any = {}) {
  if (!tool || tool.ok === false) return ''
  const input = tool.input ?? {}
  const file = input.file_path || input.path
  if (!file) return ''
  if (tool.name === 'Write') {
    return unifiedPatch(String(file).replace(/\\/g, '/'), '', String(input.content ?? ''))
  }
  if (tool.name === 'Edit') {
    const before = String(input.old_string ?? '')
    const after = String(input.new_string ?? '')
    if (!before && !after) return ''
    return unifiedPatch(String(file).replace(/\\/g, '/'), before, after)
  }
  return ''
}
