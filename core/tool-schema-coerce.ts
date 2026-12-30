// JSON Schema 的基础纯函数原语：类型匹配、局部 schema 摘要、字段路径与本地 $ref 解析、保守局部纠偏。
// 平台无关、零外部依赖；供 tool-schema.ts 的入参预检与结构化校验共用同一套类型/引用语义。

export const MAX_SCHEMA_DEPTH = 12
export const MAX_SCHEMA_SNIPPET_CHARS = 900
const NUMERIC_STRING = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function sameJson(left, right) {
  if (left === right) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, i) => sameJson(item, right[i]))
  }
  const lk = Object.keys(left)
  const rk = Object.keys(right)
  return lk.length === rk.length && lk.every(key => Object.prototype.hasOwnProperty.call(right, key) && sameJson(left[key], right[key]))
}

// 嵌套量词（如 (a+)+、(x*)*）在不可信长文本上会灾难性回溯：直接不执行该高危正则，防事件循环卡死。
export function isSafePattern(pattern) {
  return typeof pattern === 'string' && pattern.length <= 300 && !/\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)
}

export function shortValue(value, maxChars = 80) {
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

export function valueTypeName(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number' && !Number.isFinite(value)) return 'non-finite number'
  return typeof value
}

export function matchesType(type, value) {
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isPlainObject(value)
  if (type === 'null') return value === null
  return true
}

export function typeLabel(schema) {
  if (!isPlainObject(schema)) return 'any'
  if (Array.isArray(schema.enum) && schema.enum.length) return `enum ${shortValue(schema.enum, 160)}`
  if (schema.const !== undefined) return `const ${shortValue(schema.const)}`
  if (Array.isArray(schema.type)) return schema.type.join(' | ')
  if (schema.type === 'array') return `array<${typeLabel(schema.items ?? {})}>`
  return String(schema.type ?? 'any')
}

export function compactLocalSchema(node, depth = 0) {
  if (!isPlainObject(node)) return { description: 'any parameters' }
  const out: Record<string, any> = {}
  if (Array.isArray(node.enum)) out.enum = node.enum.slice(0, 24)
  else if (node.const !== undefined) out.const = node.const
  else if (node.type) out.type = node.type
  if (Array.isArray(node.required) && node.required.length) out.required = [...node.required]
  if (node.additionalProperties === false) out.additionalProperties = false
  if (node.minimum !== undefined) out.minimum = node.minimum
  if (node.maximum !== undefined) out.maximum = node.maximum
  if (node.minLength !== undefined) out.minLength = node.minLength
  if (node.maxLength !== undefined) out.maxLength = node.maxLength
  if (typeof node.pattern === 'string') out.pattern = node.pattern
  if (Array.isArray(node.anyOf)) out.anyOf = node.anyOf.slice(0, 4).map(item => compactLocalSchema(item, 9))
  if (Array.isArray(node.oneOf)) out.oneOf = node.oneOf.slice(0, 4).map(item => compactLocalSchema(item, 9))
  if (typeof node.description === 'string' && node.description) out.description = node.description.slice(0, 100)
  if (node.items && depth < 2) {
    const items = compactLocalSchema(node.items, depth + 1)
    if (isPlainObject(node.items?.properties)) {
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

export function fieldLabel(segments) {
  if (!segments.length) return '(root)'
  let label = ''
  for (const seg of segments) {
    if (typeof seg === 'number') label += `[${seg}]`
    else label += label ? `.${seg}` : String(seg)
  }
  return label
}

// 解析本地 $ref（JSON Pointer #/$defs/... 或 #/definitions/...）：合并 $ref 同级约束，防引用环与未定义路径静默通过。
export function derefLocal(schema, rootSchema) {
  if (!isPlainObject(schema) || typeof schema.$ref !== 'string') return { schema, unresolved: null }
  let current = schema
  const seen = new Set()
  for (let hop = 0; hop < 12; hop += 1) {
    const ref = current?.$ref
    if (typeof ref !== 'string') return { schema: current, unresolved: null }
    const { $ref, ...siblings } = current
    if (!ref.startsWith('#')) return { schema: siblings, unresolved: null } // 非本地远端 $ref 离线不抓取，保留同级约束
    if (seen.has(ref)) return { schema: siblings, unresolved: null } // 递归类型引用环：交由深度上限截断
    seen.add(ref)
    let target = rootSchema
    if (ref !== '#') {
      if (!ref.startsWith('#/')) return { schema: siblings, unresolved: ref }
      for (const rawPart of ref.slice(2).split('/')) {
        const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~')
        if (!target || typeof target !== 'object' || !Object.prototype.hasOwnProperty.call(target, part)) {
          target = undefined
          break
        }
        target = target[part]
      }
    }
    if (!isPlainObject(target)) return { schema: current, unresolved: ref }
    current = { ...target, ...siblings }
  }
  return { schema: current, unresolved: null }
}

// 保守局部纠偏：只处理无歧义的表示差异（数字字符串→数字/整数、'true'/'false'→布尔、嵌套同规则），
// 绝不猜测语义（如 enum 近似词改写、非整数四舍五入为 integer、字符串包成数组）。
export function coerceValue(schema, value, segments, changes, depth, rootSchema) {
  if (depth > MAX_SCHEMA_DEPTH || !isPlainObject(schema) || value === undefined || value === null) return value
  const { schema: effective } = derefLocal(schema, rootSchema ?? schema)
  if (!isPlainObject(effective) || effective.enum || effective.const !== undefined) return value
  const type = effective.type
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
  if (type === 'array' && Array.isArray(value) && effective.items) {
    let next = null
    for (let i = 0; i < value.length; i++) {
      const coerced = coerceValue(effective.items, value[i], [...segments, i], changes, depth + 1, rootSchema)
      if (coerced !== value[i]) {
        if (!next) next = value.slice()
        next[i] = coerced
      }
    }
    return next ?? value
  }
  if ((type === 'object' || (!type && effective.properties)) && isPlainObject(value) && isPlainObject(effective.properties)) {
    let next = null
    for (const [key, propSchema] of Object.entries(effective.properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      const coerced = coerceValue(propSchema, value[key], [...segments, key], changes, depth + 1, rootSchema)
      if (coerced !== value[key]) {
        if (!next) next = { ...value }
        next[key] = coerced
      }
    }
    return next ?? value
  }
  return value
}
