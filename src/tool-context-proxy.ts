// 工具执行期的内部上下文标记代理（不修改真实宿主 ctx 对象）：
// 1. 并发工具调用各自持有自己的代理，rawToolEnvelope / skipPrecheckAlreadyDone 等标记互不串扰；
// 2. 工具对 ctx 的原地写（如 TodoWrite 的 `ctx.todos = ...`）必须透传落回真实宿主 ctx，不能被副本截留；
// 3. 方法调用时 this 解析为代理，读取方法与属性透明转发到 target。

export function withToolContextFlags(ctx, flags: Record<string, any> = {}) {
  if (!ctx || (typeof ctx !== 'object' && typeof ctx !== 'function')) return ctx
  const keys = Object.keys(flags)
  if (keys.length === 0) return ctx
  return new Proxy(ctx, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(flags, prop)) return flags[prop]
      return Reflect.get(target, prop, target)
    },
    has(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(flags, prop)) return true
      return Reflect.has(target, prop)
    },
    set(target, prop, value) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(flags, prop)) {
        flags[prop] = value
        return true
      }
      return Reflect.set(target, prop, value, target)
    },
  })
}
