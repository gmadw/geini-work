// 浏览器只能执行 JS：web/ 与 /core/ 的 TypeScript 源在静态服务时剥掉类型后下发（零构建）。
// Node 22.18+ 用内置 stripTypeScriptTypes；它是实验 API，首次调用会向 stderr 打一条 ExperimentalWarning，
// 这里只在触发点临时拦掉这特定一条，其余 warning 原样放行，避免污染 geini web 与测试的 stderr。
// bun build --compile 的单文件运行时没有导出 stripTypeScriptTypes，退回 Bun.Transpiler。
import { createRequire } from 'node:module'

const nodeModule: any = createRequire(import.meta.url)('node:module')
let stripWarningHandled = false
let bunTranspiler: any = null

function stripWithNode(code: string) {
  return nodeModule.stripTypeScriptTypes(code, { mode: 'strip' })
}

export function stripTypescriptSource(code: string) {
  if (typeof nodeModule.stripTypeScriptTypes !== 'function') {
    const Bun = (globalThis as any).Bun
    if (!Bun?.Transpiler) throw new Error('stripTypeScriptTypes is unavailable in this runtime')
    bunTranspiler ??= new Bun.Transpiler({ loader: 'ts' })
    return bunTranspiler.transformSync(code)
  }
  if (stripWarningHandled) return stripWithNode(code)
  stripWarningHandled = true
  const originalEmitWarning = process.emitWarning
  process.emitWarning = function filtered(warning, ...rest) {
    const message = typeof warning === 'string' ? warning : warning?.message ?? ''
    if (message.includes('stripTypeScriptTypes')) return
    return originalEmitWarning.call(process, warning, ...rest)
  }
  try {
    return stripWithNode(code)
  } finally {
    process.emitWarning = originalEmitWarning
  }
}