// 命名规则与服务端共用：core/model-registry.js 的 displayNameFor。
// 相对路径在浏览器里解析成 /core/model-registry.js，Node 测试也能直接 import。
export { displayNameFor } from '../core/model-registry.ts'
