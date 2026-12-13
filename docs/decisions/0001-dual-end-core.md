# 0001 双端化：抽出 core/，CLI 与 Web 共用

- 状态：已采纳
- 日期：2026-12-02

## 背景

geini work 原本全部逻辑在 `src/`，Node 内置模块（fs / path / child_process / readline / http）与纯逻辑混在一起。要补 Web 前端并为安卓 App 打基础，如果直接复制一套逻辑，权限、压缩、协议转换会立刻漂移。

## 决策

1. **纯逻辑下沉 `core/`**：不 import `node:*`，不读 `process`，只接收参数、返回结果。
   - 已迁移：文本宽度、TUI 渲染/按键/选区/补全、会话文本、压缩、命令元数据、权限门、三种 provider、mock、会话摘要/修复、Web 事件协议。
   - `src/` 保留同名 shim（`export * from '../core/…'`），现有 import 与测试零改动。
2. **Node 能力留在 `src/`**：工具执行、MCP、文件、进程、会话落盘、HTTP 宿主。
3. **权限门注入化**：`core/permissions.js` 不再 import 工具注册表；`src/permissions.js` 把 live registry 的 `readOnly` 元数据注入进去。
4. **Web 宿主是适配器，不是第二套 agent**：`src/web-server.js` 直接 new `Agent`，复用 `createRuntime` 的工具/MCP/技能/hook，只把输出映射为 SSE 事件。
5. **安卓基础 = PWA + 可移植 core**；不在本阶段引入 Capacitor 依赖，先保证桌面浏览器跑通。

## 后果

- `node test/verify.js` 增加到 181 项，其中新增 core 纯净性检查、Web 静态/SSE/鉴权/路径穿越/热启动检查。
- CLI 行为不变；启动路径没有新增第三方依赖。
- MCP 服务器改为并行连接（13.7s → 2.3s）；`geini web` 先监听再后台加载运行时，页面 184ms 可开。
- Web 单会话、并发回合 409；多标签页共享同一 `messages`，这是有意的简化。
- 单文件 `dist/` 不内嵌 `web/`，`geini web` 需从源码目录运行。
- Rust 加速端口作为可选产物保留但不启用；零依赖约束不变。
