// 工具入参 JSON Schema 预校验与通用 JSON Schema 校验（纯函数，平台无关）。
// 入参预检：在权限弹窗与工具执行之前拦下明显错误的参数，回灌“出错字段 + 该字段局部 schema”。
// 通用校验（validateJsonSchema）：供 MCP outputSchema 等结构化载荷校验，不做纠偏。

import {
  MAX_SCHEMA_DEPTH,
  compactLocalSchema,
  coerceValue,
  derefLocal,
  fieldLabel,
  isPlainObject,
  isSafePattern,
  matchesType,
  sameJson,
  shortValue,
  typeLabel,
  valueTypeName,
} from './tool-schema-coerce.ts'

const MAX_ERRORS = 12

function makeErr(kind, segments, expected, actual, localNode, parentRequired) {
  return {
    kind,
    segments,
    field: fieldLabel(segments),
    expected,
    actual,
    localSchema: compactLocalSchema(localNode),
    parentRequired: Array.isArray(parentRequired) ? parentRequired : [],
  }
}

function collectSchemaErrors(schema, value, segments, errors, parentRequired, depth, rootSchema, maxErrors) {
  if (errors.length >= maxErrors || depth > MAX_SCHEMA_DEPTH) return
  if (schema === true) return
  if (schema === false) {
    errors.push(makeErr('schema', segments, 'any value (not false schema)', valueTypeName(value), {}, parentRequired))
    return
  }
  if (!isPlainObject(schema)) return
  const root = rootSchema ?? schema
  const derefed = derefLocal(schema, root)
  if (derefed.unresolved) {
    errors.push(makeErr('schema', segments, `可解析的本地 $ref（引用 ${derefed.unresolved} 未找到）`, valueTypeName(value), schema, parentRequired))
    return
  }
  schema = derefed.schema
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

  const branchErrors = sub => {
    const bucket: any[] = []
    collectSchemaErrors(sub, value, segments, bucket, isPlainObject(sub) ? sub.required ?? [] : [], depth + 1, root, maxErrors)
    return bucket
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      collectSchemaErrors(sub, value, segments, errors, schema.required ?? [], depth + 1, root, maxErrors)
      if (errors.length >= maxErrors) return
    }
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    if (!schema.anyOf.some(sub => branchErrors(sub).length === 0)) {
      errors.push(makeErr('anyOf', segments, '满足任一 anyOf 分支', `${valueTypeName(value)} ${shortValue(value)}`, schema, parentRequired))
    }
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const matched = schema.oneOf.filter(sub => branchErrors(sub).length === 0).length
    if (matched !== 1) {
      errors.push(makeErr('oneOf', segments, `恰好匹配 1 个 oneOf 分支（实际匹配 ${matched} 个）`, shortValue(value), schema, parentRequired))
    }
  }
  if (schema.not !== undefined && branchErrors(schema.not).length === 0) {
    errors.push(makeErr('not', segments, '不匹配 not 指定的结构', shortValue(value), schema.not, parentRequired))
  }

  if (schema.const !== undefined && !sameJson(schema.const, value)) {
    errors.push(makeErr('const', segments, `常量 ${shortValue(schema.const)}`, `${valueTypeName(value)} ${shortValue(value)}`, schema, parentRequired))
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
  if (Array.isArray(schema.enum) && schema.enum.length && !schema.enum.some(item => sameJson(item, value))) {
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
      errors.push(makeErr('range', segments, `>= ${schema.minimum} (${typeLabel(schema)})`, String(value), schema, parentRequired))
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(makeErr('range', segments, `<= ${schema.maximum} (${typeLabel(schema)})`, String(value), schema, parentRequired))
    }
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      errors.push(makeErr('range', segments, `> ${schema.exclusiveMinimum}`, String(value), schema, parentRequired))
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      errors.push(makeErr('range', segments, `< ${schema.exclusiveMaximum}`, String(value), schema, parentRequired))
    }
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(makeErr('range', segments, `string length >= ${schema.minLength}`, `length ${value.length}`, schema, parentRequired))
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(makeErr('range', segments, `string length <= ${schema.maxLength}`, `length ${value.length}`, schema, parentRequired))
    }
    if (isSafePattern(schema.pattern)) {
      let re = null
      try { re = new RegExp(schema.pattern) } catch { re = null }
      if (re && !re.test(value)) {
        errors.push(makeErr('pattern', segments, `匹配正则 /${schema.pattern}/`, shortValue(value), schema, parentRequired))
      }
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(makeErr('range', segments, `array length >= ${schema.minItems}`, `length ${value.length}`, schema, parentRequired))
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(makeErr('range', segments, `array length <= ${schema.maxItems}`, `length ${value.length}`, schema, parentRequired))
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
    const props = isPlainObject(schema.properties) ? schema.properties : {}
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        collectSchemaErrors(propSchema, value[key], [...segments, key], errors, required, depth + 1, root, maxErrors)
        if (errors.length >= maxErrors) return
      }
    }
    if (schema.additionalProperties === false || isPlainObject(schema.additionalProperties)) {
      for (const key of Object.keys(value)) {
        if (Object.prototype.hasOwnProperty.call(props, key)) continue
        if (schema.additionalProperties === false) {
          errors.push(makeErr('additionalProperties', [...segments, key], '不允许未声明字段（additionalProperties=false）', `${valueTypeName(value[key])} ${shortValue(value[key])}`, { type: schema.type ?? 'object' }, Object.keys(props)))
          if (errors.length >= maxErrors) return
        } else {
          collectSchemaErrors(schema.additionalProperties, value[key], [...segments, key], errors, required, depth + 1, root, maxErrors)
          if (errors.length >= maxErrors) return
        }
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i++) {
      collectSchemaErrors(schema.items, value[i], [...segments, i], errors, schema.items?.required ?? [], depth + 1, root, maxErrors)
      if (errors.length >= maxErrors) return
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
  const prepared = coerce ? coerceValue(schema, baseInput, [], changes, 0, schema) : baseInput
  const allErrors: any[] = []
  collectSchemaErrors(schema, prepared, [], allErrors, Array.isArray(schema.required) ? schema.required : [], 0, schema, MAX_ERRORS)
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

// 通用 JSON Schema 校验（供 MCP outputSchema 等结构化载荷校验）：不做纠偏、返回字段级可读错误列表。
export function validateJsonSchema(schema, value, { maxErrors = 20 } = {}) {
  const limit = Math.max(1, Number(maxErrors) || 20)
  const allErrors: any[] = []
  const root = isPlainObject(schema) ? schema : {}
  collectSchemaErrors(root, value, [], allErrors, root.required ?? [], 0, root, limit)
  const errors = allErrors.slice(0, limit)
  const message = errors.map((err, index) => `${index + 1}. 字段 \`${err.field}\`：期望 ${err.expected}；实际 ${err.actual}（${err.kind}）`).join('\n')
  return { ok: errors.length === 0, errors, totalErrors: allErrors.length, message }
}

// schemaMode 优先级：config.schemaModes[toolName]（单次回退指定工具）> tool.schemaMode > config.schemaMode（全局）> 默认 enforce。
export function resolveSchemaMode(tool, config: any = {}) {
  const valid = value => (value === 'warn' || value === 'enforce' ? value : null)
  return (
    valid(config?.schemaModes?.[tool?.name])
    ?? valid(tool?.schemaMode)
    ?? valid(config?.schemaMode)
    ?? 'enforce'
  )
}
