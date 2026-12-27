// 用户配置补丁合并的纯逻辑：与文件锁/落盘分离，便于单元测试且不依赖 Node IO。
// 平台无关：不得 import node:* 或读取 Node 全局对象。

export function mergeConfigPatch(current, patch, defaults, validate) {
  if (Object.hasOwn(patch, 'extraBody') && patch.extraBody !== undefined && patch.extraBody !== null) {
    const value = patch.extraBody
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('extraBody 必须是 JSON 对象（例如 extraBody={"top_k":20}）')
    }
  }
  const next = { ...current, ...patch }
  // 只改名称不带上新身份时，清掉旧指纹：宁可要求重新选择，也不让旧 key 把新条目错认成同一模型。
  if (Object.hasOwn(patch, 'advisorModel') && !Object.hasOwn(patch, 'advisorModelKey')) {
    next.advisorModelKey = null
  }
  const validated = validate({ ...defaults, ...next })
  for (const key of Object.keys(defaults)) {
    if (Object.hasOwn(next, key)) next[key] = validated[key]
  }
  return next
}
