# 0010 TUI 与 Web 渲染 Mermaid 图

- 状态：已采纳
- 日期：2026-12-08
- 相关：0007（TUI 表格）、0009（Web 代码块与思维导图）

## 背景

0009 只让 Web 中间栏认 `mindmap` 一种 mermaid 语法，其余 mermaid 围栏仍按代码块显示；
TUI 侧除了管道表格没有任何图支持。需求是把 mermaid 的流程图、时序图、状态图、用例图、
类图、ER、思维导图、架构图、甘特图、饼图、象限图、雷达图、XY 图、时间线、Git 图、
用户旅程、看板、桑基图、韦恩图、需求图、C4、数据包图都渲染出来。

仓库禁止运行时依赖，所以不能接 mermaid.js；两套界面又必须表现一致。为图省事在
TUI 和 Web 各写一份布局算法，会出现同一张图在两处结构不一样、只改一处的问题。

## 决策

1. **一份几何、两个后端。** `core/mermaid/` 里只写解析 + 布局 + 绘制原语调用；
   `canvas-ascii.js` 与 `canvas-svg.js` 提供同名 API（`text / rect / line / polyline /
   circle / polygon / wedge`）和各自的度量（单元格 vs 像素）。同一份 `draw-*` 代码
   在两处运行，差别只在字号与间距。终端画布存「连线方向位」而不是字符，输出时再决定
   `┌ ┬ ┼`，任意顺序画线都能正确收口；文字与箭头直接占格。

2. **解析器按语法家族分组**（每个都只产出 `节点 + 边 + 分组` 或专用模型）：
   - `parse-flow`：flowchart / graph，形状、链式边、`|标签|`、subgraph、方向。
   - `parse-uml`：class / state / ER / requirement，处理成员块、基数、`[*]`。
   - `parse-blocks`：usecase / C4 / architecture，参与者、Boundary、`service`。
   - `parse-seq`：参与者、消息箭头、Note、loop/alt/opt/par/else 分块。
   - `parse-data`：pie / quadrant / radar / xy / sankey / venn / packet。
   - `parse-plan`：gantt（日期与 `after` 依赖）/ timeline / journey / kanban / gitGraph。
   - `mindmap`：从 0009 的纯函数搬进 core；Web 不再保留专用外框，和其他图共用 `web/mermaid.ts`。

3. **图类型识别与降级**：`source.js` 先剥掉 front-matter、`%%` 注释、`accTitle`、
   `classDef/style/linkStyle/click`，再按首个关键字认类型；认不出、解析为空或绘制抛错
   时，TUI 与 Web 都退回原来的代码块（Web 还会做语法高亮），不吞内容。

4. **TUI 集成**：`core/tui/mermaid.ts` 缓存「源码 + 宽度 → 行」，按终端宽度裁切；
   `rows.js` 对 `mermaid` / `mindmap` 围栏隐藏围栏行，直接画图并标记 `volatile`，
   流式期间不提前定稿（与表格同一套退让规则）。图统一用 `COLORS.diagram`（256 色 109，
   低饱和），不额外上色。

5. **Web 集成**：`web/mermaid.ts` 只做外框（标题、复制源码、导出 SVG、导出 PNG），思维导图也走这里；SVG 由
   `core/mermaid` 生成，标签在生成时已 `escapeXml`；浏览器里用 `DOMParser` 挂节点，
   测试环境没有 `DOMParser` 时把原文留在 `figure[data-svg]`。导出颜色在点击时读页面
   CSS 变量，跟随当前主题。复制的是原始 mermaid 源码。

   PNG 走零依赖路径（`web/raster.ts`）：SVG 塞进 Blob → `Image` 解码 → `canvas.drawImage`
   → `canvas.toBlob('image/png')`，2 倍缩放、超宽图按最长边 8192px 折回，并用当前主题的
   底色填背景。不引入 canvas / sharp / resvg 之类依赖；代价是只能在浏览器里导出，终端没有
   像素图，TUI 只提供字符图，不提供 SVG/PNG 导出。

6. **终端是「可读近似」而不是像素复刻**：饼图/雷达图用条带，象限图用 2×2 网格，
   桑基图用缩进流量条，韦恩图用集合/交集表；SVG 侧才是扇形、散点、多边形、带状流。
   这条边界写进代码注释，避免以后拿终端输出和浏览器逐像素对比。

7. **不引入依赖**，也不加载 mermaid.js 的 WASM / CDN。

## 后果

- 新增 `core/mermaid/*`（22 个模块，单文件 18–271 行）与 `core/tui/mermaid.ts`、
  `web/mermaid.ts`、`web/raster.ts`、`web/block-actions.ts`；原 `web/mindmap.ts` 已删除，思维导图并入统一管线。
- `test/verify.ts` 新增 7 条用例：22 种图全覆盖（ASCII 宽度 ≤ 80 列、SVG 无
  `undefined/NaN`）、流程图/类图/时序图结构、数据与计划类图内容、SVG 转义与箭头标记、
  TUI 围栏隐藏与失败回退、Web 外框的复制/导出 SVG/导出 PNG 与失败回退；静态路由补
  `/mermaid.ts`、`/core/mermaid/index.ts` 可取。
- 已知边界：`RL` / `BT` 方向按 `LR` / `TB` 处理（不反向排布）；跨层边走右侧/下方
  走廊，密集图可能重叠；终端宽度不足时按列裁切；主题色在渲染时取样，切换主题后
  需要重新渲染才更新。SVG/PNG 导出都是独立文件；PNG 由浏览器 canvas 编码（零依赖），TUI 不提供导出。