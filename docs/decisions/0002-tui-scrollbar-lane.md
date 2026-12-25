# 0002 TUI 滚动条：交给终端，不自己画

- 状态：已采纳
- 日期：2026-12-02

## 背景

geini work 的 TUI 原本是 alt-screen 全帧重绘：应用自己画滚动条（`▲ █ ░ ▼` 满格竖条），自己处理滚轮、拖动和框选复制。

用户拿 minimax-code 的截图对比后指出问题：Windows Terminal 自己在窗口最右边有 16px 的滚动条带（上下有箭头），鼠标移到右缘就出现。应用再画一条自己的，两条并排——而且终端那条在 alt screen 下永远是空的：

- alt screen 的缓冲区**恒等于窗口高度**，终端滚动条没有可滚范围 → 箭头点不动、中间没有滑块。
- minimax-code 默认走 **document 模式**，转录进终端原生回滚缓冲，缓冲区比视口高 → 终端那条带子里就有滑块，能拖。

像素证据（两张对比截图）：

| | 应用滚动条 | 终端滚动条带 |
|---|---|---|
| minimax-code | 网格最后一列，2px 细条 | x=917–933，16px，带滑块 |
| geini work（全帧） | 满格 `▲ █ ░ ▼` | 同样的 16px，**空的** |

关键结论：**应用画什么都盖不住终端那条带子**（终端是画在客户端区之上的），唯一的办法是让终端自己的滚动条有滑块，也就是改用 document 模式。

## 决策

1. **默认 document 模式**：不�� alt screen，转录「定稿的行」追加打印（进终端回滚缓冲），「还在写的最后一条 + 弹窗 + 页脚」原地重画。
2. **不画应用滚动条**：终端那条就是滚动条。
3. **不抢鼠标**：不启用鼠标上报，滚轮、滚动条、框选、复制全部归终端（`Ctrl+Shift+C`）。应用内选区和 copy-on-select 只保留在 `--fullscreen` 模式。
4. **保留 `--fullscreen`**：旧的 alt-screen 全帧模式（自带滚动条、应用内选区、窗口变宽时正文重新折行），作为可选开关。
5. **翻页键不再由应用消费**：document 模式下 `Ctrl+↑↓`/`PgUp`/`PgDn` 归终端；raw 模式下终端收不到这些键，所以键盘翻页在 document 模式不可用，滚轮和滚动条可用。
6. **几何仍集中在 `core/tui/frame.ts`**：fullscreen 模式的渲染和鼠标命中读同一份 `tuiContentBox()` / `tuiScrollbarLayout()`。

## 后果

- document 模式下窗口变宽**不会**重排已经打印的历史（那是终端回滚缓冲里的死文本），新行按新宽度折行；`--fullscreen` 保留重排。
- document 模式下应用不知道用户滚到了哪，上滚后有输出时视图会被拉回底部。
- copy-on-select 换成终端原生框选（`Ctrl+Shift+C` 或右键复制）；要旧的拖选即复制请加 `--fullscreen`。
- 状态栏提示随之变化：document 模式显示 `Enter send · wheel/scrollbar scroll · Ctrl+Shift+C copy`。
- 新增 `core/tui/document.ts`（document 模式的输出计划）与 `core/tui/rows.ts` 的 `stableRowCount()`。
- `core/tui/` 拆成 `palette.js`（配色）、`rows.js`（转录排版）、`frame.js`（fullscreen 版面）、`document.js`（document 版面）、`render.js`（状态与出口）。
