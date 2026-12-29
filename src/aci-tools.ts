// 小模型确定性小工具：Calculator、JsonQuery、DateTime。
// 计算内核在 core/ 纯函数模块中；这里只做入参约束、文件读取与超时/体积保护，全部 readOnly 走统一权限与并行调度。

import { stat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { evaluateExpression, formatMathResult } from '../core/math-expr.ts'
import { queryJsonText } from '../core/json-query.ts'
import { formatNow, addDateTime, diffDateTime, weekdayInfo, daysInMonth, isLeapYear } from '../core/datetime.ts'

const MAX_JSON_FILE_BYTES = 2 * 1024 * 1024

const calculatorTool = {
  name: 'Calculator',
  readOnly: true,
  description:
    '精确计算数学表达式（不要心算多步运算）。支持 + - * / % ^（或 **）、括号、pi/e、sqrt/abs/round(x,d)/floor/ceil/min/max/pow/ln/log/log10/log2/sin/cos/tan/gcd/lcm/fact 等。禁止变量或代码。例："(128*1.15-20)/3"、"round(sqrt(2), 4)"。',
  input_schema: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: '数学表达式，例如 "round((200*0.85+50)/3, 2)"' },
      precision: { type: 'integer', minimum: 1, maximum: 15, description: '有效数字位数（默认 12，用于消除浮点尾差）' },
    },
    required: ['expression'],
  },
  async run(input) {
    const value = evaluateExpression(input.expression)
    return formatMathResult(value, input.precision ?? 12)
  },
}

const jsonQueryTool = {
  name: 'JsonQuery',
  readOnly: true,
  description:
    '查询/过滤/聚合 JSON 文本或本地 JSON 文件，避免把大 JSON 全塞进上下文。input 传 JSON 字符串（或 file_path 传本地 .json 文件路径，二选一）。query 语法：点路径 a.b.0.name、下标 [0]/[-1]、切片 [1:4]、通配 [*]、条件过滤 [?(@.age>=18)]（== != < <= > >=）、特殊键名 ["a.b"]；用 | 或 operation 接函数：length()、keys()、values()、sum(price)、avg()、min()、max()、pick(name,age)、sort()、unique()、flatten()、first()。例：query="users[?(@.age>=18)] | pick(name,age)"；或 query="items"、operation="sum"、args=["price"]。',
  input_schema: {
    type: 'object',
    properties: {
      input: { type: 'string', description: '原始 JSON 文本字符串（与 file_path 二选一）' },
      file_path: { type: 'string', description: '本地 JSON 文件路径（绝对或相对当前工作区；≤2MiB）' },
      query: { type: 'string', description: '查询路径与管道表达式，省略则对整体应用 operation' },
      operation: { type: 'string', enum: ['length', 'keys', 'values', 'type', 'sum', 'avg', 'min', 'max', 'unique', 'sort', 'reverse', 'first', 'last', 'flatten', 'pick'] },
      args: { type: 'array', items: { type: 'string' }, description: 'operation 的参数，如 sum 的字段名或 pick 的字段列表' },
      raw: { type: 'boolean', description: '当结果为单个字符串时不加 JSON 引号直接返回' },
      max_output_chars: { type: 'number', minimum: 200, maximum: 100000, description: '最大输出字符数（默认 20000）' },
    },
    required: [],
  },
  async run(input, ctx) {
    const hasInput = typeof input.input === 'string' && input.input.trim() !== ''
    const hasFile = typeof input.file_path === 'string' && input.file_path.trim() !== ''
    if (hasInput === hasFile) throw new Error('JsonQuery 需要且只需要提供 input（JSON 文本）或 file_path（本地 JSON 文件）其中一个')
    let text = input.input
    if (hasFile) {
      const cwd = ctx?.cwd ?? process.cwd()
      const target = path.resolve(cwd, input.file_path)
      const info = await stat(target)
      if (info.isDirectory()) throw new Error(`file_path 指向的是目录而非文件：${input.file_path}`)
      if (info.size > MAX_JSON_FILE_BYTES) throw new Error(`JSON 文件过大（${info.size} 字节，上限 ${MAX_JSON_FILE_BYTES}）：请先用 Grep/Read 定位片段或用更小的 JSON 文件`)
      text = await readFile(target, 'utf8')
    }
    return queryJsonText(text, {
      query: input.query ?? '',
      operation: input.operation ?? '',
      args: input.args ?? [],
      raw: input.raw === true,
      maxOutputChars: input.max_output_chars ?? 20000,
    })
  },
}

const dateTimeTool = {
  name: 'DateTime',
  readOnly: true,
  description:
    '确定性日期时间计算与时区换算，不要凭记忆猜当前日期、星期、闰年或加减天数。action：now（当前时刻，可传 timeZone 如 Asia/Shanghai）、add（在 date 或当前时刻上加减 years/months/weeks/days/hours/minutes/seconds，月末自动钳制如 1月31日+1月=2月末）、diff（计算 end - start 的秒/分/时/天与本地日历天数差 calendarDays，传 start 和 end）、weekday（星期、ISO 周序号、是否周末，传 date）、daysInMonth（传 year、month）、isLeapYear（传 year）。未写时区的日期按 timeZone（默认 UTC）解释。',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['now', 'add', 'diff', 'weekday', 'daysInMonth', 'isLeapYear'], description: '操作类型，默认 now' },
      timeZone: { type: 'string', description: 'IANA 时区名，例如 "Asia/Shanghai"、"UTC"、"America/New_York"，默认 "UTC"' },
      date: { type: 'string', description: '起始日期（add/weekday 用），格式 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss 或带偏移 ISO' },
      start: { type: 'string', description: 'diff 的起始日期时间' },
      end: { type: 'string', description: 'diff 的结束日期时间（减去 start）' },
      years: { type: 'number', description: '加减年数（add 可选）' },
      months: { type: 'number', description: '加减月数（add 可选）' },
      weeks: { type: 'number', description: '加减周数（add 可选）' },
      days: { type: 'number', description: '加减天数（add 可选）' },
      hours: { type: 'number', description: '加减小时数（add 可选）' },
      minutes: { type: 'number', description: '加减分钟数（add 可选）' },
      seconds: { type: 'number', description: '加减秒数（add 可选）' },
      year: { type: 'integer', description: '年份（daysInMonth / isLeapYear 用）' },
      month: { type: 'integer', description: '月份 1–12（daysInMonth 用）' },
    },
    required: [],
  },
  async run(input) {
    const action = input.action ?? 'now'
    const tz = input.timeZone || 'UTC'
    let result
    if (action === 'now') result = formatNow(Date.now(), tz)
    else if (action === 'add') {
      const hasDelta = ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds'].some(k => input[k] !== undefined && input[k] !== 0)
      if (!hasDelta) throw new Error('action="add" 至少需要给一个非零偏移量（如 days: 7 或 months: 1）')
      result = addDateTime(Date.now(), { ...input, timeZone: tz })
    } else if (action === 'diff') result = diffDateTime({ start: input.start, end: input.end, timeZone: tz })
    else if (action === 'weekday') result = weekdayInfo(input.date, tz)
    else if (action === 'daysInMonth') result = { year: input.year, month: input.month, daysInMonth: daysInMonth(input.year, input.month), leapYear: isLeapYear(input.year) }
    else if (action === 'isLeapYear') result = { year: input.year, isLeapYear: isLeapYear(input.year) }
    else throw new Error(`未知 action "${action}"`)
    return JSON.stringify(result, null, 2)
  },
}

export const ACI_TOOLS = [calculatorTool, jsonQueryTool, dateTimeTool]
