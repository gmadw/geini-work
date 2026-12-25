// Web 宿主路由表：精确路由走 Map，动态路由按注册顺序匹配；精确路由优先于 pattern。
// 路由描述：{ method, path, handler } 或 { method, pattern, handler }。
export function createWebRouter() {
  const exact = new Map()
  const patterns = []

  function add(route) {
    if (!route || typeof route.handler !== 'function') {
      throw new Error('Web route needs a handler function')
    }
    const method = String(route.method ?? 'GET').toUpperCase()
    if (route.pattern) {
      if (!(route.pattern instanceof RegExp)) {
        throw new Error(`Web route pattern must be a RegExp: ${method} ${route.pattern}`)
      }
      patterns.push({ method, pattern: route.pattern, handler: route.handler })
      return
    }
    const path = String(route.path ?? '')
    if (!path.startsWith('/')) {
      throw new Error(`Web route path must start with "/": ${method} ${path}`)
    }
    const key = `${method} ${path}`
    if (exact.has(key)) throw new Error(`Duplicate web route: ${key}`)
    exact.set(key, route.handler)
  }

  function addRoutes(routes) {
    for (const route of routes) add(route)
    return router
  }

  function match(method, pathname) {
    const verb = String(method ?? 'GET').toUpperCase()
    const handler = exact.get(`${verb} ${pathname}`)
    if (handler) return { handler, params: null }
    for (const route of patterns) {
      if (route.method !== verb) continue
      const params = route.pattern.exec(pathname)
      if (params) return { handler: route.handler, params }
    }
    return null
  }

  function entries() {
    const exactEntries = []
    for (const [key, handler] of exact) {
      const split = key.indexOf(' ')
      exactEntries.push({ method: key.slice(0, split), path: key.slice(split + 1), handler })
    }
    return {
      exact: exactEntries,
      patterns: patterns.map(route => ({ ...route })),
    }
  }

  const router = {
    add,
    addRoutes,
    match,
    entries,
    get size() {
      return exact.size + patterns.length
    },
  }
  return router
}