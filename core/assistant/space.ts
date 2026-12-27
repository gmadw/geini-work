
// 事项（space）与事项简报：跨任务、跨会话存活的工作单位。
// 简报是七分区固定模板——固定分区等于清单，模型必须逐项填写或显式留空，
// 自由散文迟早会丢掉"下一步"和"待定问题"。纯逻辑：不读文件、不看环境。

export const SPACE_SECTIONS = ['最新进展', '推进建议', '约定', '已定事项', '进展', '待定问题', '下一步']

// 用户会直接看到的两个分区必须短：它们是清单的头条，不是会议纪要。
export const SECTION_LIMITS = { 最新进展: 60, 推进建议: 120 }
const DEFAULT_SECTION_LIMIT = 4000

export function emptySections() {
  return Object.fromEntries(SPACE_SECTIONS.map(name => [name, '']))
}

// 与 assistant/loop.ts 的指纹同源：djb2，确定性、无依赖、够用作"内容有没有变"。
export function revisionOf(text) {
  const value = String(text ?? '')
  let hash = 5381
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0
  }
  return hash.toString(36)
}

// 目录名只用来定位，认人靠名字；纯中文名也要能建事项，所以 slug 之后固定缀一个内容指纹，
// 否则「开场卡片改版」与「开场卡片改造」会撞进同一个目录。
export function spaceIdFromName(name) {
  const label = String(name ?? '').trim()
  if (!label) return ''
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40)
  return `${slug || 'space'}-${revisionOf(label)}`
}

export function renderContext(sections) {
  return `${SPACE_SECTIONS.map(name => `## ${name}\n${String(sections?.[name] ?? '').trim() || '无'}`).join('\n\n')}\n`
}

// 容错解析：用户手改过的文件里可能有额外标题，认不出就跳过那一节，不能因此把整份简报读丢。
export function parseContext(text) {
  const sections = emptySections()
  let current = null
  let buffer = []
  const flush = () => {
    if (current) sections[current] = buffer.join('\n').trim() === '无' ? '' : buffer.join('\n').trim()
    buffer = []
  }
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      flush()
      const name = heading[1].trim()
      current = SPACE_SECTIONS.includes(name) ? name : null
      continue
    }
    if (current) buffer.push(line)
  }
  flush()
  return sections
}

export function validateSections(sections) {
  const errors = []
  for (const [name, value] of Object.entries(sections ?? {})) {
    const limit = SECTION_LIMITS[name] ?? DEFAULT_SECTION_LIMIT
    const text = String(value ?? '').trim()
    if (text.length > limit) errors.push(`「${name}」最多 ${limit} 字，现在 ${text.length} 字`)
    if (name === '推进建议' && text.split(/\r?\n/).filter(Boolean).length > 2) {
      errors.push('「推进建议」最多 2 条，一条一行')
    }
  }
  return errors
}

// 局部写入：只替换传进来的分区，其余保持原样；revision 过期就拒绝并回传当前内容，
// 让模型在"现在这一版"上合并，而不是把别人的修改悄悄覆盖掉。
export function applyWrite(currentText, { sections = {}, revision = null } = {}) {
  const current = revisionOf(currentText)
  if (revision && String(revision) !== current) {
    return { ok: false, conflict: true, revision: current, currentText: String(currentText ?? '') }
  }
  const merged = { ...parseContext(currentText) }
  const unknown = []
  for (const [name, value] of Object.entries(sections ?? {})) {
    if (!SPACE_SECTIONS.includes(name)) {
      unknown.push(name)
      continue
    }
    merged[name] = String(value ?? '').trim()
  }
  if (unknown.length) {
    return { ok: false, errors: [`不认识的分区：${unknown.join('、')}；可用 ${SPACE_SECTIONS.join('、')}`], revision: current }
  }
  const errors = validateSections(merged)
  if (errors.length) return { ok: false, errors, revision: current }
  const text = renderContext(merged)
  return { ok: true, text, revision: revisionOf(text), sections: merged }
}

// 执行 Agent 的简报摘录：只带会影响它怎么做的几节，不把整份简报塞进每个任务。
export function spaceExcerpt(space, sections, { maxChars = 1200 }: any = {}) {
  const names = ['最新进展', '约定', '待定问题', '下一步']
  const lines = [`事项：${space?.name ?? '(未命名)'}`]
  if (space?.goal) lines.push(`目标：${space.goal}`)
  if (space?.projects?.length) lines.push(`关联项目：${space.projects.join('、')}`)
  for (const name of names) {
    const text = String(sections?.[name] ?? '').trim()
    if (text) lines.push(`${name}：${text}`)
  }
  const body = lines.join('\n')
  return body.length <= maxChars ? body : `${body.slice(0, maxChars)}\n[... 省略 ${body.length - maxChars} 字 ...]`
}
