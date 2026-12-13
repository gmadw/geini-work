// 向用户提问的平台无关内核：校验与归一化提问、归一化答案、给模型的结果文本。
// 这里不做任何 IO：宿主（TUI / Web / ACP / REPL）负责把面板画出来、再把用户的选择传回来。
// 四个宿主共用同一份校验与文案，模型看到的说法才不会因端而异。

export const QUESTION_LIMITS = Object.freeze({
  minOptions: 2,
  maxOptions: 4,
  maxQuestionChars: 400,
  maxHeaderChars: 24,
  maxLabelChars: 80,
  maxDescriptionChars: 200,
  maxOtherChars: 500,
})

// 宿主固定追加的一项。模型不需要也不应该自己写「其他」，否则面板上会出现两行同名的入口。
export const OTHER_OPTION = Object.freeze({ label: '其他（自己输入）' })

const UNAVAILABLE_TAIL = '请自行决定最合理的方案继续，并在最终答复里写明所选方案与理由。'

function fail(reason, hint) {
  return { ok: false, reason, hint }
}

// 文本来自模型：首尾空白与内部换行都要收掉，宿主按行渲染时才不会多算出几行。
function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

// 重复判定只看大小写与空白：模型写 "Vite" 和 " vite " 时，选项会完全无法区分。
function labelKey(label) {
  return oneLine(label).toLowerCase()
}

// 模型常把「推荐」写进 label 结尾而不是 recommended 字段。这只是显示标记，不属于选项名：
// 剥掉它，宿主统一用 recommended 画徽标，避免出现「xx（推荐）（推荐项）」的双重标记。
const RECOMMEND_MARK = /[（(]\s*(?:推荐|recommended)\s*[)）]$/i

function hasRecommendMark(label) {
  return RECOMMEND_MARK.test(oneLine(label))
}

function stripRecommendMark(label) {
  return oneLine(label).replace(RECOMMEND_MARK, '').trim()
}

export function normalizeQuestion(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return fail('invalid_input', '提问输入必须是对象：至少要有 question 与 options')
  }
  const question = oneLine(input.question)
  if (!question) return fail('empty_question', 'question 不能为空：写清需要用户决定什么')
  if (question.length > QUESTION_LIMITS.maxQuestionChars) {
    return fail(
      'too_long',
      `question 超过 ${QUESTION_LIMITS.maxQuestionChars} 字（当前 ${question.length}）：拆成更短的一题`,
    )
  }
  const header = oneLine(input.header)
  if (header.length > QUESTION_LIMITS.maxHeaderChars) {
    return fail(
      'too_long',
      `header 超过 ${QUESTION_LIMITS.maxHeaderChars} 字（当前 ${header.length}）：只写一个短标签`,
    )
  }
  if (!Array.isArray(input.options)) {
    return fail(
      'invalid_options',
      `options 必须是数组：给 ${QUESTION_LIMITS.minOptions}–${QUESTION_LIMITS.maxOptions} 个选项`,
    )
  }
  if (input.options.length < QUESTION_LIMITS.minOptions || input.options.length > QUESTION_LIMITS.maxOptions) {
    return fail(
      'option_count',
      `options 需要 ${QUESTION_LIMITS.minOptions}–${QUESTION_LIMITS.maxOptions} 项（当前 ${input.options.length} 项）：合并相近方案，或拆成多次提问`,
    )
  }

  const options = []
  const seen = new Set()
  const marked = new Set()
  const explicit = new Map()
  for (const [position, item] of input.options.entries()) {
    if (!item || typeof item !== 'object') {
      return fail('invalid_options', `第 ${position + 1} 个选项不是对象：每项写 label / description / recommended`)
    }
    const label = stripRecommendMark(item.label)
    if (hasRecommendMark(item.label)) marked.add(position + 1)
    explicit.set(position + 1, typeof item.recommended === 'boolean')
    if (!label) {
      return fail('empty_label', `第 ${position + 1} 个选项缺 label：给方案起一个一眼能看懂的名字`)
    }
    if (label.length > QUESTION_LIMITS.maxLabelChars) {
      return fail(
        'too_long',
        `选项「${label}」的 label 超过 ${QUESTION_LIMITS.maxLabelChars} 字（当前 ${label.length}）：细节挪到 description`,
      )
    }
    const description = oneLine(item.description)
    if (description.length > QUESTION_LIMITS.maxDescriptionChars) {
      return fail(
        'too_long',
        `选项「${label}」的 description 超过 ${QUESTION_LIMITS.maxDescriptionChars} 字（当前 ${description.length}）：只写取舍代价`,
      )
    }
    const key = labelKey(label)
    if (seen.has(key)) {
      return fail('duplicate_label', `选项「${label}」与前面某项重复（忽略大小写与空白）：两项必须能区分`)
    }
    seen.add(key)
    options.push({ index: position + 1, label, description, recommended: item.recommended === true })
  }

  let recommended = options.filter(option => option.recommended)
  if (recommended.length === 0) {
    // 只在 label 里写了「推荐」、漏掉 recommended 字段时，按它的字面意图补一次：
    // 否则整次提问被拒，用户还要再等一轮。显式写了 recommended: false 的选项不猜。
    const inferred = options.filter(option => marked.has(option.index) && !explicit.get(option.index))
    if (inferred.length === 1) {
      inferred[0].recommended = true
      recommended = inferred
    }
  }
  if (recommended.length !== 1) {
    return fail(
      'recommended_count',
      `恰好要有 1 个选项标 recommended: true（当前 ${recommended.length} 个）：把你最推荐的方案标出来`,
    )
  }

  return {
    ok: true,
    question: { question, header, options, recommendedIndex: recommended[0].index },
  }
}

// 只认整数序号：宿主传 2.5、true 或 "abc" 都说明它没有真的选中某一项。
function optionAnswer(options, value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim()
  if (!/^\d+$/.test(text)) return null
  const option = options.find(item => item.index === Number(text))
  return option ? { kind: 'option', index: option.index, label: option.label } : null
}

function otherAnswer(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const limit = QUESTION_LIMITS.maxOtherChars
  // 超长截断而不是拒绝：用户的原话比完整长度更重要，不能因为写长了就把这次回答丢掉。
  return { kind: 'other', text: text.length > limit ? `${text.slice(0, limit - 1)}…` : text }
}

// 宿主返回值形态不统一（对象、数字、字符串都可能出现），这里统一收成四种之一。
// 认不出或越界的输入一律按"已取消"收尾（与 ACP「超时或无有效结果按已取消」一致），
// 绝不凭空替用户选推荐项。
export function normalizeAnswer(question, raw) {
  const options = Array.isArray(question?.options) ? question.options : []
  if (raw === null || raw === undefined) return { kind: 'cancelled' }

  if (typeof raw === 'number' || typeof raw === 'string') {
    const trimmed = String(raw).trim()
    if (!trimmed) return { kind: 'cancelled' }
    const byIndex = optionAnswer(options, trimmed)
    if (byIndex) return byIndex
    const byLabel = options.find(option => labelKey(option.label) === labelKey(trimmed))
    if (byLabel) return { kind: 'option', index: byLabel.index, label: byLabel.label }
    // 认不出是哪一项就当成用户自己写的答案：宁可带上原文，也不替用户做决定。
    return otherAnswer(trimmed) ?? { kind: 'cancelled' }
  }

  if (typeof raw === 'object') {
    const kind = String(raw.kind ?? '').trim().toLowerCase()
    if (kind === 'cancelled' || kind === 'cancel') return { kind: 'cancelled' }
    if (kind === 'unavailable') {
      return { kind: 'unavailable', reason: raw.reason === 'cap' ? 'cap' : 'non_interactive' }
    }
    if (kind === 'other') return otherAnswer(raw.text ?? raw.value) ?? { kind: 'cancelled' }
    if (kind === 'option') return optionAnswer(options, raw.index ?? raw.value) ?? { kind: 'cancelled' }
    // 宿主只给了字段没写 kind：按字段判断。
    if (raw.index !== undefined) return optionAnswer(options, raw.index) ?? { kind: 'cancelled' }
    if (raw.text !== undefined) return otherAnswer(raw.text) ?? { kind: 'cancelled' }
  }
  return { kind: 'cancelled' }
}

export function renderQuestionResult(question, answer) {
  const options = Array.isArray(question?.options) ? question.options : []
  const kind = answer?.kind

  if (kind === 'option') {
    const option = options.find(item => item.index === answer.index)
    const label = answer.label ?? option?.label ?? `第 ${answer.index} 项`
    const recommended = option?.recommended === true
    return `用户选择了第 ${answer.index} 项「${label}」${recommended ? '（推荐项）' : ''}。请按这个选择继续。`
  }
  if (kind === 'other') {
    return `用户没有选任何选项，自己写下了答案：\n${answer.text}\n请按这个答案继续。`
  }
  if (kind === 'cancelled') {
    return '用户取消了选择。不要再就同一个问题提问，按已有信息继续。'
  }
  // 两种不可用必须能区分：宿主根本没法弹面板，和本轮已经问够了，是不同的处境。
  const why = answer?.reason === 'cap' ? '本轮提问已达上限' : '宿主非交互，无法弹出选项'
  return `当前无人可问（${why}）。不要再重试提问，${UNAVAILABLE_TAIL}`
}

// Web 提交体校验：越界序号、空文本、未知 kind 一律报错，由调用方转成 400。
export function normalizeQuestionAnswer(body, question) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('invalid_body', '提交体必须是对象：{ kind: "option" | "other" | "cancel", index?, text? }')
  }
  const options = Array.isArray(question?.options) ? question.options : []
  const kind = String(body.kind ?? '').trim().toLowerCase()

  if (kind === 'cancel') return { ok: true, answer: { kind: 'cancelled' } }

  if (kind === 'option') {
    const answer = optionAnswer(options, body.index)
    if (!answer) {
      return fail('index_out_of_range', `序号 ${body.index ?? ''} 不存在：本题只有 1–${options.length} 项`)
    }
    return { ok: true, answer }
  }

  if (kind === 'other') {
    const answer = otherAnswer(body.text)
    if (!answer) return fail('empty_text', '自定义答案不能为空：写清你的选择，或直接取消')
    return { ok: true, answer }
  }

  return fail('unknown_kind', `未知的 kind "${body.kind ?? ''}"：只支持 option、other、cancel`)
}
