// 工具入参 JSON Schema 预校验与保守局部纠偏（纯函数，平台无关）。
// 目标：在权限弹窗与工具执行之前拦下明显错误的参数，回灌“出错字段 + 该字段局部 schema”，
// 让模型下一轮只改错字段，而不是收到 EISDIR / NaN 静默结果 / 整份大 schema。

const MAX_ERRORS = 12
const MAX_SCHEMA_SNIPPET_CHARS = 900
const MAX_COERCE_DEPTH = 10
const NUMERIC_STRING = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function shortValue(value, maxChars = 80) {
  let text
  if (value === undefined) text = 'undefined'
  else if (typeof value === 'string') text = JSON.stringify(value)
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  if (text === undefined) text = String(value)
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}

function valueTypeName(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number' && !Number.isFinite(value)) return 'non-finite number'
  return typeof value
}

function matchesType(type, value) {
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isPlainObject(value)
  if (type === 'null') return value === null
  return true
}

function typeLabel(schema) {
  if (!isPlainObject(schema)) return 'any'
  if (Array.isArray(schema.enum) && schema.enum.length) return `enum ${shortValue(schema.enum, 160)}`
  if (Array.isArray(schema.type)) return schema.type.join(' | ')
  if (schema.type === 'array') return `array<${typeLabel(schema.items ?? {})}>`
  return String(schema.type ?? 'any')
}

function compactLocalSchema(node, depth = 0) {
  if (!isPlainObject(node)) return { description: 'any parameters' }
  const out: Record<string, any> = {}
  if (Array.isArray(node.enum)) out.enum = node.enum.slice(0, 24)
  else if (node.type) out.type = node.type
  if (Array.isArray(node.required) && node.required.length) out.required = [...node.required]
  if (node.minimum !== undefined) out.minimum = node.minimum
  if (node.maximum !== undefined) out.maximum = node.maximum
  if (node.minLength !== undefined) out.minLength = node.minLength
  if (typeof node.description === 'string' && node.description) out.description = node.description.slice(0, 100)
  if (node.items && depth < 2) {
    const items = compactLocalSchema(node.items, depth + 1)
    if (isPlainObject(node.items?.properties) && depth >= 0) {
      const props = {}
      for (const [key, propSchema] of Object.entries(node.items.properties)) {
        const prop = compactLocalSchema(propSchema, 9)
        if (isPlainObject(prop)) delete prop.description
        props[key] = prop
      }
      items.properties = props
    }
    out.items = items
  } else if (isPlainObject(node.properties) && depth < 1) {
    const props = {}
    for (const [key, propSchema] of Object.entries(node.properties).slice(0, 8)) {
      const prop = compactLocalSchema(propSchema, 9)
      if (isPlainObject(prop)) delete prop.description
      props[key] = prop
    }
    out.properties = props
  }
  let encoded = ''
  try {
    encoded = JSON.stringify(out)
  } catch {
    encoded = ''
  }
  if (encoded.length > MAX_SCHEMA_SNIPPET_CHARS) {
    const minimal: Record<string, any> = {}
    if (out.type || out.enum) Object.assign(minimal, out.type ? { type: out.type } : {}, out.enum ? { enum: out.enum } : {})
    if (out.required) minimal.required = out.required
    minimal.note = '局部 schema 较长已折叠可选嵌套，完整定义请用 ToolSearch 查看'
    return minimal
  }
  return out
}

function fieldLabel(segments) {
  if (!segments.length) return '(root)'
  let label = ''
  for (const seg of segments) {
    if (typeof seg === 'number') label += `[${seg}]`
    else label += label ? `.${seg}` : String(seg)
  }
  return label
}

// 保守局部纠偏：只处理无歧义的表示差异（数字字符串→数字/整数、'true'/'false'→布尔、嵌套同规则），
// 绝不猜测语义（如 enum 近似词改写、非整数四舍五入为 integer、字符串包成数组）。
function coerceValue(schema, value, segments, changes, depth) {
  if (depth > MAX_COERCE_DEPTH || !isPlainObject(schema) || value === undefined || value === null) return value
  if (schema.enum) return value
  const type = schema.type
  if (type === 'integer' || type === 'number') {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed && NUMERIC_STRING.test(trimmed)) {
        const num = Number(trimmed)
        if (Number.isFinite(num) && (type === 'number' || Number.isInteger(num))) {
          changes.push({ field: fieldLabel(segments), from: value, to: num })
          return num
        }
      }
    }
    return value
  }
  if (type === 'boolean' && typeof value === 'string') {
    const lower = value.trim().toLowerCase()
    if (lower === 'true' || lower === 'false') {
      const next = lower === 'true'
      changes.push({ field: fieldLabel(segments), from: value, to: next })
      return next
    }
    return value
  }
  if (type === 'array' && Array.isArray(value) && schema.items) {
    let next = null
    for (let i = 0; i < value.length; i++) {
      const coerced = coerceValue(schema.items, value[i], [...segments, i], changes, depth + 1)
      if (coerced !== value[i]) {
        if (!next) next = value.slice()
        next[i] = coerced
      }
    }
    return next ?? value
  }
  if ((type === 'object' || (!type && schema.properties)) && isPlainObject(value) && isPlainObject(schema.properties)) {
    let next = null
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      const coerced = coerceValue(propSchema, value[key], [...segments, key], changes, depth + 1)
      if (coerced !== value[key]) {
        if (!next) next = { ...value }
        next[key] = coerced
      }
    }
    return next ?? value
  }
  return value
}

function collectSchemaErrors(schema, value, segments, errors, parentRequired, depth) {
  if (errors.length >= MAX_ERRORS || depth > MAX_COERCE_DEPTH) return
  if (!isPlainObject(schema)) return
  if (value === undefined) {
    const required = Array.isArray(parentRequired) && segments.length
      ? parentRequired.includes(String(segments[segments.length - 1]))
      : false
    if (required) {
      errors.push({
        kind: 'required',
        segments,
        field: fieldLabel(segments),
        expected: typeLabel(schema),
        actual: 'missing (required field not provided)',
        localSchema: compactLocalSchema(schema),
        parentRequired: Array.isArray(parentRequired) ? parentRequired : [],
      })
    }
    return
  }
  const type = schema.type
  if (type) {
    const types = Array.isArray(type) ? type : [type]
    if (!types.some(item => matchesType(item, value))) {
      errors.push({
        kind: 'type',
        segments,
        field: fieldLabel(segments),
        expected: typeLabel(schema),
        actual: `${valueTypeName(value)} ${shortValue(value)}`,
        localSchema: compactLocalSchema(schema),
        parentRequired: Array.isArray(parentRequired) ? parentRequired : [],
      })
      return
    }
  } else if (isPlainObject(schema.properties) && !isPlainObject(value)) {
    errors.push({
      kind: 'type',
      segments,
      field: fieldLabel(segments),
      expected: 'object',
      actual: `${valueTypeName(value)} ${shortValue(value)}`,
      localSchema: compactLocalSchema(schema),
      parentRequired: Array.isArray(parentRequired) ? parentRequired : [],
    })
    return
  }
  if (Array.isArray(schema.enum) && schema.enum.length && !schema.enum.some(item => item === value || JSON.stringify(item) === JSON.stringify(value))) {
    errors.push({
      kind: 'enum',
      segments,
      field: fieldLabel(segments),
      expected: `one of ${shortValue(schema.enum, 160)}`,
      actual: `${valueTypeName(value)} ${shortValue(value)}`,
      localSchema: compactLocalSchema(schema),
      parentRequired: Array.isArray(parentRequired) ? parentRequired : [],
    })
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({ kind: 'range', segments, field: fieldLabel(segments), expected: `>= ${schema.minimum} (${typeLabel(schema)})`, actual: String(value), localSchema: compactLocalSchema(schema), parentRequired: parentRequired ?? [] })
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push({ kind: 'range', segments, field: fieldLabel(segments), expected: `<= ${schema.maximum} (${typeLabel(schema)})`, actual: String(value), localSchema: compactLocalSchema(schema), parentRequired: parentRequired ?? [] })
    }
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push({ kind: 'range', segments, field: fieldLabel(segments), expected: `string length >= ${schema.minLength}`, actual: `length ${value.length}`, localSchema: compactLocalSchema(schema), parentRequired: parentRequired ?? [] })
    }
  }
  if (isPlainObject(value)) {
    const required = Array.isArray(schema.required) ? schema.required : []
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
        const childSchema = isPlainObject(schema.properties) && schema.properties[key] ? schema.properties[key] : { description: `required field "${key}"` }
        errors.push({
          kind: 'required',
          segments: [...segments, key],
          field: fieldLabel([...segments, key]),
          expected: `required ${typeLabel(childSchema)}`,
          actual: 'missing (required field not provided)',
          localSchema: compactLocalSchema(childSchema),
          parentRequired: required,
        })
      }
    }
    if (isPlainObject(schema.properties)) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          collectSchemaErrors(propSchema, value[key], [...segments, key], errors, required, depth + 1)
          if (errors.length >= MAX_ERRORS) return
        }
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i++) {
      collectSchemaErrors(schema.items, value[i], [...segments, i], errors, schema.items?.required ?? [], depth + 1)
      if (errors.length >= MAX_ERRORS) return
    }
  }
}

export function formatSchemaErrors(toolName, errors, changes = [], totalErrors = errors.length) {
  const lines = [
    `[input_error] 工具 "${toolName}" 参数未通过 schema 预校验（工具未执行、未进入权限确认）。`,
    `请只修正下列出错字段后重新调用 "${toolName}"（参数必须是 JSON 对象，字段类型严格匹配）：`,
  ]
  errors.forEach((err, index) => {
    lines.push(`${index + 1}. 字段 \`${err.field}\`：期望 ${err.expected}；实际 ${err.actual}（${err.kind}）`)
    const snippet: Record<string, any> = { localSchema: err.localSchema }
    if (err.parentRequired?.length) snippet.parentRequired = err.parentRequired
    lines.push(`   局部 schema: ${JSON.stringify(snippet)}`)
  })
  if (totalErrors > errors.length) lines.push(`…另有 ${totalErrors - errors.length} 处字段错误未列出，修正后如仍失败会一并回灌。`)
  if (changes.length) {
    lines.push(`已自动应用的保守局部纠偏（无需重发改动项）：${changes.map(item => `${item.field}: ${shortValue(item.from)}→${shortValue(item.to)}`).join(', ')}`)
  }
  lines.push(`完整参数定义可用 ToolSearch(names=["${toolName}"]) 查看。`)
  return lines.join('\n')
}

export function prepareToolInput(tool, rawInput, { coerce = true } = {}) {
  const toolName = String(tool?.name ?? 'tool')
  // 工具可另给 inputPrecheckSchema 声明真正的运行时硬契约：input_schema 里的软必填/软引导（如缺验收标准交由运行时兜底提示）不被预检短路。
  const schema = tool?.inputPrecheckSchema ?? tool?.input_schema ?? tool?.inputSchema ?? { type: 'object' }
  const baseInput = rawInput ?? {}
  const changes: any[] = []
  const prepared = coerce ? coerceValue(schema, baseInput, [], changes, 0) : baseInput
  const allErrors: any[] = []
  collectSchemaErrors(schema, prepared, [], allErrors, Array.isArray(schema.required) ? schema.required : [], 0)
  const errors = allErrors.slice(0, MAX_ERRORS)
  return {
    ok: errors.length === 0,
    input: prepared,
    changes,
    errors,
    totalErrors: allErrors.length,
    message: errors.length ? formatSchemaErrors(toolName, errors, changes, allErrors.length) : '',
  }
}
