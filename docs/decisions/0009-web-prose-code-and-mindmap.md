# 0009 中间栏 Markdown：代码块高亮与思维导图

- 状态：已采纳
- 日期：2026-12-08

## 背景

Web 界面中间栏的正文一直由 `web/format.js` 的 `renderProse` 渲染：标题、列表、行内代码、
围栏代码块、管道表格。实测（最小 DOM 桩跑一遍样例）三件事的状态是：

- **语法高亮：不支持。** 围栏代码块只是 `code.textContent = 原文`，0 个 token span，
  也没有语言角标。共享高亮器 `core/highlight` 早就存在，但只有右侧检视栏的
  `web/panel.js` 在用。
- **表格：已支持。** `parseTable` 认 GFM 三件套、对齐与 `\|` 转义，样式在 `.prose table`。
- **思维导图：不支持。** 模型输出的 ```mermaid mindmap 块原样当代码打印出来。

## 决策

1. **代码块复用同一套高亮器**，不再各写一份规则：`renderProse` 调 `web/highlight.js`
   （转发 `core/highlight/index.js`），token 一律用 `textContent` 写入 span，
   颜色走既有的 `--tok-*` 变量，亮暗两套主题都不用新增颜色。
2. **代码块与导图都套一层带头部栏的外框**（`.code-block` / `.mindmap-frame`）：头部左边是
   语言名或「思维导图」标题，右上角放动作按钮，正文自己在框里滚动。原先用
   `pre[data-lang]::before` 画的语言角标因此撤掉——按钮要能被点，就不能塞进 `<pre>` 里
   （选中复制会把按钮文字一起带走）。
3. **右上角两个动作**：
   - 代码块「复制」：把围栏里的原文写进剪贴板（不是带 span 的 DOM），成功后在按钮上闪一下
     「已复制」。`copyText` 抽到 `web/clipboard.js`，`view.js` 原样再导出，
     避免 `format.js` 反向依赖 `view.js` 形成循环。
   - 导图「导出 SVG」：`mindmapSvg(layout, palette)` 是纯函数，直接按布局数据拼一份独立
     SVG 文本——样式写进属性、节点文字转义、带 `xmlns`，脱离页面 CSS 也能打开；颜色在点击时
     读页面上的 CSS 变量，所以导出跟随当前主题。文件名走 `mindmapFileName`（去掉
     `\ / : * ? " < > |` 与空白）。
4. **流式有上限**：`fenceTokens` 在超过 64 KiB 或 12000 个 token 时返回 `null` 退回纯文本。
   中间栏每来一个 chunk 就整块重画，超大代码块不能每次都重新切 token。
5. **思维导图新模块 `web/mindmap.js`**，纯函数 + 一层 DOM：
   - `parseMindmap`：认 mermaid 的缩进语法（`root((…))` / `[…]` / `:::` / `::icon()`），
     剥掉 `root` 这个 id 前缀与装饰后缀；多个顶层节点时补一个虚拟根，避免画出孤岛。
   - `layoutMindmap`：横向树，叶子从上往下排，父节点落在子节点跨度的中线上；
     宽度按「东亚字符 1em、其余 0.56em」估算——没有 DOM 量字，只保证不重叠。
   - `renderMindmap`：画成 SVG（`createElementNS` + `textContent`），外层 `.mindmap-scroll` 负责滚动。
   - 只有 ```mindmap，或 ```mermaid 且正文以 `mindmap` 开头才当导图；其它 mermaid 图仍按代码块显示。
6. **不引入依赖**：仓库禁止运行时依赖，所以不接 mermaid / markmap，自己解析 + 排版。

## 后果

- `web/format.js` 325 行、`web/mindmap.js` 306 行、`web/clipboard.js` 23 行，都在单文件上限内。
- 新模块由 `serveStatic` 的兜底路由提供（`cache-control: no-cache` + ETag），不需要改
  `staticStamp` 的名单；`verify.js` 增加一条 `/mindmap.js` 可取到的断言。
- 回归用例：围栏 token 完整覆盖原文、认不出语言/超大块退回纯文本、导图层级解析、
  同层节点不重叠、根节点对齐子节点中线、非 mindmap 的 mermaid 块不误判；
  导出 SVG 的命名空间/内联样式/转义/文件名；复制与导出两个按钮真的被点过
  （`test/fixtures/dom-stub.mjs` 提供最小 DOM、剪贴板与 `createObjectURL` 桩，用完还原全局对象）。
- 局限：导图只支持 mermaid mindmap 一种语法，节点文字宽度是估算值；
  字号或字体变化时可能出现轻微溢出，靠 `.mindmap-scroll` 横向滚动兜住。
  导出只有 SVG，没有 PNG。
