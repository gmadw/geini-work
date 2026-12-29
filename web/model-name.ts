// 命名规则与服务端共用：core/model-registry.ts 的 displayNameFor 与 MODEL_NAME_MAX。
// 相对路径在浏览器里解析成 /core/model-registry.ts，Node 测试也能直接 import。
export { MODEL_NAME_MAX, displayNameFor } from '../core/model-registry.ts'
