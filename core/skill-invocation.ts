// 技能调用分类：区分“用户斜杠/选择器显式调用”和“模型按描述自行触发”。
// frontmatter 支持：
//   invocation: both | user | model   （也接受 user-only / model-only 别名）
//   user-invocable: false             （等价于 invocation: model）
//   disable-model-invocation: true    （等价于 invocation: user）
// 布尔值按字符串 "true"/"false" 解析；未知取值保持默认 both，不因写错一个开关让技能消失。

function parseBool(value) {
  if (typeof value === 'boolean') return value
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'true' || text === 'yes' || text === '1') return true
  if (text === 'false' || text === 'no' || text === '0') return false
  return undefined
}

export function normalizeSkillInvocation(data: any = {}) {
  const source = data && typeof data === 'object' ? data : {}
  let user = true
  let model = true
  const rawMode = String(source.invocation ?? source['skill-invocation'] ?? '').trim().toLowerCase()
  if (rawMode === 'user' || rawMode === 'user-only' || rawMode === 'manual' || rawMode === 'human') {
    user = true
    model = false
  } else if (rawMode === 'model' || rawMode === 'model-only' || rawMode === 'auto') {
    user = false
    model = true
  } else if (rawMode === 'none' || rawMode === 'disabled') {
    user = false
    model = false
  }
  const userInvocable = parseBool(source['user-invocable'] ?? source.userInvocable)
  if (userInvocable === false) user = false
  const disableModel = parseBool(source['disable-model-invocation'] ?? source.disableModelInvocation)
  if (disableModel === true) model = false
  const disableUser = parseBool(source['disable-user-invocation'] ?? source.disableUserInvocation)
  if (disableUser === true) user = false
  const mode = user && model ? 'both' : user ? 'user' : model ? 'model' : 'none'
  return { mode, userInvocable: user, modelInvocable: model }
}

export function isModelInvocableSkill(skill) {
  return skill?.modelInvocable !== false && skill?.invocation !== 'user' && skill?.invocation !== 'none'
}

export function isUserInvocableSkill(skill) {
  return skill?.userInvocable !== false && skill?.invocation !== 'model' && skill?.invocation !== 'none'
}
