## 使用的系统与方法

浏览器端 UI（`web/`）没有引入任何 UI 框架、CSS 预处理器或工具类库。样式方法可以概括为「原生 HTML + 单一 CSS 文件 + CSS 自定义属性作设计令牌」，与项目根目录的「零依赖 Coding Agent」定位一致。

- `web/index.html` 只加载一个样式表 `<link rel="stylesheet" href="/style.css">`，所有页面骨架用原生元素加 `class` 描述，图标以隐藏的 SVG `<symbol id="i-*">` sprite + `<svg class="ico"><use href="#i-plus"></use></svg>` 引用。
- `web/timeline.html` 作为独立入口使用第二套样式表 `/timeline.css`，两套 CSS 各自定义自己的 `--bg / --panel / --ink / --accent …` 令牌，互不共享。
- 未使用 Tailwind、CSS-in-JS、PostCSS 等构建期处理；`package.json` 中也没有相关 devDependency。

## 设计令牌与关键文件

核心视觉层集中在两个文件：

- `web/style.css`（约 5400 行）——主界面（会话栏 + 会话视图 + 输入坞 + 弹出层）的全部规则，包含浅色默认值、`@media (prefers-color-scheme: dark)` 与 `[data-theme="dark"]` 双通道深色覆盖。
- `web/timeline.css`（约 313 行）——独立时间线页（`.turn / .block / details.inject` 等）的完整样式，同样自带浅色/深色变量。
- `web/theme.ts`——唯一涉及主题逻辑的 TS 文件，暴露三个纯函数：`applyTheme(theme, toggle, {doc, win})`、`initTheme(...)`、`flipTheme(...)`，全部通过参数注入 `document/window/localStorage` 以便测试。

设计令牌统一挂到 `:root` 上的 CSS 自定义属性，包括：

- 表面与结构：`--bg / --paper / --rail / --hover / --active / --line / --line-strong`
- 文本层级：`--ink / --ink-2 / --ink-3`
- 品牌色：`--accent / --accent-soft / --amber / --red`
- 语法高亮语义色：`--tok-comment / --tok-string / --tok-number / --tok-keyword / --tok-literal / --tok-function / --tok-tag / --tok-attr / --tok-meta`
- 按钮反白：`--btn-ink / --btn-ink-fg / --btn-ink-hover`
- 阴影：`--shadow-soft / --shadow-lift`，遮罩 `--veil`
- 排版尺寸：`--radius / --radius-sm / --ease`
- 字体栈：`--ui`（system-ui / Segoe UI / PingFang SC）、`--mono`（Cascadia Mono / SFMono）
- 布局常量：`--rail-left / --rail-right / --sidebar-w / --panel-w / --measure`

CSS 里几乎只使用 `var(--*)`，颜色与尺寸不在组件选择器里硬编码；组件类如 `.icon-btn / .btn / .thread-head / .branch-pop / .session-list` 都从上述令牌取值，这是本仓库观察到的主要组织约定。

## 明暗主题的切换机制

主题状态由三层配合实现：

1. **系统偏好**：`html, body` 使用 `color-scheme: light`；`@media (prefers-color-scheme: dark) :root:not([data-theme="light"])` 覆盖同一批 `--*` 变量，因此用户不做任何操作时会自动跟随系统。
2. **手动覆盖**：`:root[data-theme="dark"]` 与浅色 `:root:not([data-theme="light"])` 同时存在，允许在系统暗色下强制切回浅色。切换按钮 `#theme-toggle` 位于侧栏 footer。
3. **持久化与访问性**：`web/theme.ts` 将用户选择写入 `localStorage['geini.theme']`，读取顺序为「HTML 预设 → localStorage → `matchMedia('(prefers-color-scheme: dark)')`」；同时更新按钮的 `aria-label` 与 `title` 为中文「切换到浅色 / 切换到深色」，保持 ARIA 与可见标签同步。

应用启动时在 `web/app.ts` 中调用 `initTheme(toggleBtn, ...)`，点击回调走 `flipTheme(...)`。因为逻辑通过参数注入 DOM/storage，测试可以直接传入桩对象（该函数的注释显式说明这一点）。

`index.html` 顶部还声明了成对的 `<meta name="theme-color">`（浅色 `#f4f5f6` / 深色 `#0c0f0e`），让浏览器地址栏与 PWA manifest 也参与同一色板。

## 响应式与容器查询约定

样式基于原生媒体查询而非 JS 断点：

- `body { overflow: hidden; overscroll-behavior: none }` 采用桌面优先的固定视口布局，主区域通过 `--rail-left / --rail-right / --measure` 约束宽度。
- 窄屏适配用媒体查询把 `wide-only` / `narrow-only` 两组辅助类的显隐互换（例如侧栏收起按钮、展开按钮）；`splitter-sidebar` 使用 `role="separator"` + `aria-orientation="vertical"` + `aria-valuemin/max/now`，支持拖拽调宽并双击复位。
- 代码内注释提示 `@container dock` 用于窄到放不下时的降级布局（见 `index.html` 第 370 行注释指向 `style.css` 的容器查询块），说明容器查询在此仅作为局部降级手段。

## 图标与滚动条约定

- 所有图标以 24×24 viewBox 的 `<symbol>` 定义于 `.sprite` 中，通过 `<svg class="ico"><use href="#id"></use></svg>` 复用；`.ico` 统一 `fill: none; stroke: currentColor`，因此图标颜色跟随文字色自动适配主题。
- 全局滚动条被定制为细窄样式：标准 `scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent` 加 `::-webkit-scrollbar-thumb` 覆盖，颜色仍从令牌取值。
- 可访问性方面保留了 `:focus-visible { outline: 2px solid var(--accent) }`、`.sr-only`、`::selection` 着色以及 `input, textarea { caret-color: var(--accent) }` 的一致性设置。

## 已观察到的约定（描述性）

- 颜色、字号、圆角、阴影均通过 `:root` 上的 CSS 变量提供，组件选择器直接引用 `var(--*)`；这是 `style.css` 与 `timeline.css` 的共同做法。
- 明暗模式在两处 CSS 内以「默认浅色 + `@media prefers-color-scheme` 覆盖 + `[data-theme]` 手动覆盖」三段方式实现，且 `[data-theme]` 与 `prefers-color-scheme` 使用相同变量集合。
- 主题相关的 TS 逻辑集中在单文件 `theme.ts`，接口形如 `(element, options = {})`，通过参数注入 `doc/win/storage`。
- 每个 HTML 入口只挂载一份样式表；不同入口（主界面 vs 时间线）拥有独立的令牌命名空间，未做跨文件抽象。