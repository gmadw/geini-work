// Web 与 TUI 共用同一套高亮规则；浏览器入口只做转发。
// 相对路径在浏览器里会解析成 /core/highlight/index.js，由 web-server 的 /core/ 静态路由提供。
export { highlight, languageOf, languageFromLabel } from '../core/highlight/index.js'
