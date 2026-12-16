# 性能改造记录（2026-12-02）

工具：`@el4cteo/fast-anything` 0.8.6（已注册到 Claude Code 与项目 `.geini/mcp.json`）。
工作负载：`node test/workload.mjs` —— 400 次 TUI 追加 + 重绘，随后 3 轮 Grep/Glob。

## 1. 采样

```bash
fast-anything scan -- node test/workload.mjs
```

| # | 函数 | 时间占比 | 结论 |
|---|---|---:|---|
| 1 | `core.tui.render.renderTuiFrame` | 45.8% | port it |
| 2 | `core.tui.render.tuiScrollbarLayout` | 40.7% | 被 renderTuiFrame 连带移植 |
| 3 | `core.tui.render.screenRows` | 40.7% | 同上 |
| 4 | `core.tui.render.layoutRows` | 34.1% | 同上 |
| 5 | `core.tui.render.pushEntryRows` | 18.6% | 同上 |
| 6 | `core.text.width.wrapSanitizedLines` | 8.5% | — |
| 7 | `core.text.width.sanitizeTuiText` | 6.3% | — |

## 2. Rust 端口

```bash
fast-anything port core.tui.render.renderTuiFrame
# 手写 .fast/ports/core.tui.render.renderTuiFrame/src/lib.rs
fast-anything verify core.tui.render.renderTuiFrame
```

结果：

- **400/400 条真实调用逐字节一致**（Unicode 宽度、ANSI、中文、弹窗、滚动条、选区、状态栏全部覆盖）。
- 单次调用：JavaScript **14.2µs**，Rust **592.2µs**（42× 慢）。
- 原因不是 Rust 实现慢，而是**边界成本**：每次调用都要把整份 transcript 序列化成 JSON 送过 napi；JS 侧的 `WeakMap` 增量布局只重排最后一条目。
- `fast-anything verify` 因此拒绝启用；本项目也**不 `--force`**。端口作为可选构建物保留，`dependencies` 仍为空。

## 3. 真正生效的优化

采样暴露了 JS 侧的复杂度问题：流式追加会不断重排「最后一条目」，`pushEntryRows` 把其中已经定稿的行一遍遍重新折行，整体 **O(n²)**。

在 `core/tui/render.js` 增加按 `(行文本, 宽度)` 的折行缓存：

- 每个宽度一个 `Map`，上限 4096 行，超限清空，长会话不会无限占内存。
- 已完成的行只折一次；新增行仍然正常计算。
- 缓存只影响布局结果复用，不改变任何输出（181 项测试全绿）。

| 指标 | 改造前 | 改造后 |
|---|---:|---:|
| `test/workload.mjs` tui_ms（3 次中位） | 122–130 ms | **79–87 ms** |
| tools_ms | 129–137 ms | 129–140 ms（不变，受 rg 子进程支配） |
| 测试 | 174 passed | 181 passed |

## 4. 复现

```bash
node test/workload.mjs
fast-anything scan -- node test/workload.mjs
fast-anything bench
fast-anything status
```

`.fast/report.md` 与 `.fast/report.svg` 是 fast-anything 生成的报告；`.fast/target/` 可随时删除。

## 5. 启动延迟修复（同日）

现象：`geini web` 执行后约 14 秒页面才可打开。

定位：

```bash
# 只测 runtime 装配（不打端口）
node .tmp/startup-timing.mjs   # 临时代码
```

| 阶段 | 耗时 |
|---|---:|
| 无 MCP / 无插件 | 7–12 ms |
| 全部 MCP（17 个，串行） | **13,697 ms** |

逐服务器（旧串行实现）：context7 2083ms、deepwiki 1639ms、markitdown 1608ms、github 1589ms（失败）、windows-mcp 1473ms、calculator 864ms……**fast-anything 仅 49ms**。根因是 `connectServers` 串行 + `runWebCommand` 在监听端口前 `await createRuntime`。

修复：

1. `connectServers` 改为 `Promise.all` 并行启动，所有服务器启动后再按配置顺序做重名检测与装配。
2. `geini web` 先 `startWebServer` 监听，再后台 `createRuntime`；`/api/state` 增加 `ready/starting/runtimeError`，首条 `/api/chat` 等待就绪。
3. 前端在 `ready:false` 时显示「加载工具…」并每 700ms 轮询，不阻塞页面。

结果：

| 指标 | 修复前 | 修复后 |
|---|---:|---:|
| Web 页面可打开 | 约 14 s | **184 ms** |
| 全部 MCP 就绪 | 13.7 s（串行） | **2.3 s**（并行） |
| 启动后立即看到的工具数 | 0（还没连） | 9 个内置工具 |

## 6. 后续可做

- 若 TUI 仍是瓶颈，把增量布局下沉到**行级**：缓存最后一条目已定稿行的 `rows`，只排版新增行；目前条目级缓存 + 折行缓存已经把主要 O(n²) 消掉。
- 不要为了「用上 Rust」而启用跨边界的逐帧渲染；正确的 Rust 位置是**一次调用做一大段工作**（如整份 transcript 的批量搜索），而不是每 120ms 一次的帧拼装。
- MCP 启动可再加「单服务器超时」（例如 5s）与结果缓存，进一步压低头部延迟。

## 7. 启动与工具路径二次评估（2026-12-16）

对象：branch `geini-work` @ `4572fc3`；环境 Windows / Node v22.23.2。所有数字均来自本机实测（`test/bench.mjs`、`test/workload.mjs`、`--mock -p` 端到端计时、`node --cpu-prof`）。

### 7.1 采样结论

- `--help` 启动几乎全是 ESM 模块加载（`compileSourceTextModule` / `internalModuleStat` / `getPackageScopeConfig`）：`src/cli.js` 顶层一次性 import 了约 25 个模块，即使只打帮助或跑 `-p` 也要全量编译。
- mock 单轮 `-p` 的 CPU profile 中 `spawnSync` 约 156 ms 来自 `shellEnvironmentDescription → detectShell → findGitBash → which('where.exe')`：标准路径已能命中时仍无条件同步 spawn `where.exe` 查 PATH。
- `workspaceSnapshot → gitStatus` 每轮约 28–30 ms；`extension-mentions.js` 正则 test 首轮约 15 ms；`maybeCompact → availableTools` 对工具表 `JSON.stringify` 约 8 ms。
- 本机 `vendor/rg/rg.exe`（14.1.1）单次调用固定约 125 ms，而 PATH 上的 rg 15.2.0 为 17–20 ms——这是环境/二进制差异，不是 JS 代码瓶颈；`verify.js` 有测试锁死"优先解析内置二进制"，未改解析顺序。

### 7.2 已落地改动

| 改动 | 文件 | 结果 |
|---|---|---:|
| 顶层 import 改为按分支动态 `import()`（保留 `verify.js` 静态断言依赖的源码形态） | `src/cli.js` | `bench.mjs` `startup_ms` **280 ms → 52–60 ms** |
| `findGitBash` 在环境变量派生的候选路径命中后直接返回，不再 spawn `where.exe` | `src/shell-runtime.js` | 首调 **161.4 ms → 0.4 ms** |
| 单轮请求的三项 token 估算只算一次，压缩重试时才重算 | `src/agent.js` | 等价清理，微基准收益 < 0.2 ms/轮 |

端到端：`GEINI_HOME=<tmp> node bin/geini.js --mock -p "hello"` 三次均值 **971 ms → 684 ms（约 -30%）**。

### 7.3 同批修正的逻辑缺陷（附回归用例）

1. **Grep 默认 `head_limit` 双轨**：`src/ripgrep.js` 非多行路径默认不限条、多行 JSON 默认 1000；`src/tools.js` 的 `grepBuiltin` 默认 100 且 `count` 模式完全忽略上限。同一查询有/无 rg 或带 `glob`（走内置实现）时返回条数不一致。现统一默认 100，`count` 模式也受上限约束。回归：`test/verify.js` 新增 `grep: default head_limit is the same with or without ripgrep`。
2. **墙钟预算下 Bash 被误转后台**：`bashTool` 用 `(input.timeout ?? 0) < remaining` 判断是否允许转后台，模型没写 `timeout` 且本轮剩余墙钟 < 120 s 时，任何超时命令都会在预算到点后被转入后台继续运行，墙钟形同虚设。改为按默认 120 s 的 `requestedTimeout` 比较。回归：`test/long-task-p1.js` 新增 `wall-clock budget kills a Bash command that omitted timeout instead of backgrounding it`。

### 7.4 验证

- `node test/verify.js`：704 passed, 0 failed
- `node test/long-task-p1.js`：12 passed, 0 failed
- `node test/bench.mjs`：`startup_ms` 52–60 ms；`grep_ms` 仍是 ~150 ms（内置 rg 环境问题，未变）
- `node test/workload.mjs`：`tui_ms` 95–102 ms，`tools_ms` 489–526 ms（与改动前同量级）

### 7.5 仍未做 / 后续候选

- `workspaceSnapshot` 每批工具前同步 spawn `git status`（约 30 ms/轮）：可考虑按 cwd 缓存 mtime 或改为短防抖，但会改变"文件被外部改动"的检测时机，需先确认语义。
- `extension-mentions.js` 每次提示词对所有扩展名逐条跑正则：曾尝试按名称缓存 RegExp，微基准只省 ~1 ms/30 名，已回退。
- `Session.list` 读整份历史算摘要、TUI `screenRows` 每次全量 `sanitizeTuiText`，大历史/大屏时才显著。
- `grepTool` 在同时给 `path` 与 `glob` 时刻意绕过 rg 走内置实现；原因未查明，若要统一可显著提升该组合的速度（本机受内置 rg 慢影响，收益方向视环境而定）。
