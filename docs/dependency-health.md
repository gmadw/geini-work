# geini 依赖体检报告

生成时间：2026-12-25T02:26:02.528Z
扫描范围：368 个 JS 文件（bin / src / core / scripts / web / mcp / start.js）

## 结论

- 运行时依赖：0（零依赖）
- optionalDependencies：0
- devDependencies：0
- Node 内置模块：19 个，共 326 处 import
- core/ 文件：128 个，其中直接依赖 node: 的 0 个
- 无直接 node: 导入的文件：242 个；Node 耦合文件：126 个

> 零依赖策略不变：加速用的 Rust/napi 产物属于可选构建物，不写进 `dependencies`；
> 缺失时 CLI / Web 自动回退到纯 JS 实现。

## package.json 体检

| 字段 | 值 |
| --- | --- |
| name / version | `geini work@2.0.0` |
| type | `module` |
| engines.node | `>=22.0.0` |
| bin | `geini` |
| dependencies | **无** |
| devDependencies | **无** |
| optionalDependencies | **无** |

## Node 专属 API 清单

按模块汇总；`kind` 为 `node-only` 的模块在浏览器/安卓中必须换成宿主适配器。

| 模块 | 位置数 | 移植性 | 浏览器/安卓替代 | 用到的 API |
| --- | ---: | --- | --- | --- |
| `node:path` | 103 | **node-only** | POSIX path helpers in core | `basename`, `dirname`, `join`, `path`, `resolve`, `sep` |
| `node:fs/promises` | 87 | **node-only** | OPFS / server RPC | `*`, `access`, `appendFile`, `chmod`, `constants`, `copyFile`, `lstat`, `mkdir`, `mkdtemp`, `open`, `readFile`, `readdir`, `readlink`, `realpath`, `rename`, `rm`, `stat`, `statfs`, `symlink`, `unlink`, `utimes`, `writeFile` |
| `node:child_process` | 29 | **node-only** | Web Worker / server RPC | `execFile`, `execFileSync`, `spawn`, `spawnSync` |
| `node:os` | 22 | **node-only** | navigator / server RPC | `homedir`, `hostname`, `os`, `tmpdir` |
| `node:crypto` | 21 | partial | Web Crypto (crypto.randomUUID, subtle.digest) | `createHash`, `randomBytes`, `randomUUID` |
| `node:fs` | 18 | **node-only** | OPFS / server RPC | `constants`, `copyFileSync`, `createReadStream`, `existsSync`, `mkdirSync`, `mkdtempSync`, `readFileSync`, `realpathSync`, `renameSync`, `rmSync`, `statSync`, `writeFileSync` |
| `node:url` | 15 | partial | URL + import.meta.url | `fileURLToPath` |
| `node:readline` | 7 | **node-only** | DOM input events | `emitKeypressEvents`, `readline` |
| `node:net` | 5 | **node-only** | server-only | `isIP`, `net` |
| `node:util` | 4 | **node-only** | — | `promisify` |
| `node:process` | 3 | **node-only** | — | `process` |
| `node:dns/promises` | 2 | **node-only** | server RPC (DNS lookup) | `lookup`, `resolve` |
| `node:events` | 2 | **node-only** | — | `EventEmitter` |
| `node:http` | 2 | **node-only** | server-only | `http` |
| `node:zlib` | 2 | **node-only** | — | `inflateRawSync`, `zlib` |
| `node:assert/strict` | 1 | **node-only** | — | `assert` |
| `node:readline/promises` | 1 | **node-only** | DOM input events | `readline` |
| `node:sqlite` | 1 | **node-only** | — | `*` |
| `node:string_decoder` | 1 | partial | TextDecoder({ stream: true }) | `StringDecoder` |

### 逐文件明细

- `mcp/_lib/args.mjs` — node:path:4
- `mcp/_lib/memory-store.mjs` — node:path:9, node:fs/promises:5, node:os:8, node:crypto:7, node:fs:6
- `mcp/_lib/sessions.mjs` — node:path:8, node:fs/promises:5, node:os:7, node:fs:6, node:zlib:10
- `mcp/_lib/symbols.mjs` — node:path:4
- `mcp/fs-map.mjs` — node:path:5, node:fs/promises:4
- `mcp/git.mjs` — node:child_process:5
- `mcp/http.mjs` — node:net:5, node:dns/promises:6
- `mcp/index.mjs` — node:path:8, node:fs/promises:5, node:os:7, node:crypto:6
- `mcp/sysinfo.mjs` — node:path:6, node:fs/promises:8, node:child_process:7, node:os:5
- `mcp/text.mjs` — node:fs/promises:4, node:crypto:5
- `scripts/arch-check.mjs` — node:path:5, node:fs/promises:4, node:url:6
- `scripts/build-cli.mjs` — node:path:3, node:child_process:1, node:fs:2, node:url:4
- `scripts/dep-health.mjs` — node:path:2, node:fs/promises:1, node:url:3
- `scripts/insights-report.mjs` — node:path:5, node:fs/promises:4, node:url:6
- `scripts/long-task-quality.mjs` — node:path:5, node:fs/promises:3, node:os:4, node:assert/strict:2
- `scripts/memory-eval.mjs` — node:path:7, node:fs/promises:6, node:url:8
- `scripts/memory-mirror.mjs` — node:path:13, node:url:14
- `scripts/phase3-ab-report.mjs` — node:path:4, node:fs:3, node:url:6, node:process:5
- `scripts/phase3-ab-worker.mjs` — node:path:6, node:fs/promises:3, node:os:5, node:crypto:4, node:fs:62, node:url:8, node:process:7
- `scripts/phase3-ab.mjs` — node:path:4, node:fs/promises:3, node:child_process:6, node:url:7, node:process:5
- `scripts/prompt-shadow.mjs` — node:path:10, node:fs/promises:8, node:os:9
- `scripts/version.mjs` — node:path:6, node:fs:5
- `src/acp-runners.js` — node:path:2, node:fs/promises:1
- `src/acp-stdio-client.js` — node:path:5, node:fs/promises:4, node:child_process:1, node:fs:3, node:readline:2
- `src/acp-stdio.js` — node:readline:1
- `src/acp.js` — node:net:2, node:http:1
- `src/advisor-evidence.js` — node:path:4, node:fs/promises:3, node:child_process:2, node:util:5
- `src/agent.js` — node:path:48, node:crypto:49
- `src/artifacts.js` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/assistant-cli.js` — node:readline:4
- `src/assistant-config.js` — node:path:5, node:fs/promises:4
- `src/assistant-handoff-store.js` — node:path:6, node:fs/promises:5
- `src/assistant-merge.js` — node:path:5, node:fs/promises:4
- `src/assistant-run-hub.js` — node:path:4
- `src/assistant-run-store.js` — node:path:5, node:fs/promises:4
- `src/assistant-worker-runtime.js` — node:path:5
- `src/assistant-worktree.js` — node:path:7, node:fs/promises:6, node:child_process:5
- `src/browser.js` — node:path:1, node:child_process:2
- `src/cli.js` — node:path:13, node:fs/promises:554, node:url:12
- `src/clipboard.js` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/config-command.js` — node:readline:2, node:readline/promises:1
- `src/config.js` — node:path:5, node:fs/promises:2, node:os:4, node:crypto:3
- `src/cron-runner.js` — node:fs/promises:4
- `src/cron.js` — node:path:4, node:fs/promises:2, node:crypto:3
- `src/db-tools.js` — node:path:6, node:fs/promises:5, node:sqlite:23
- `src/digest.js` — node:path:6, node:fs/promises:5
- `src/extension-add.js` — node:path:5, node:fs/promises:3, node:os:4
- `src/extensions.js` — node:path:2, node:fs/promises:1
- `src/folder-import.js` — node:path:1, node:fs/promises:2
- `src/forgotten.js` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/fs-atomic.js` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/history.js` — node:path:1, node:fs/promises:2
- `src/hooks.js` — node:path:3, node:fs/promises:2, node:child_process:1
- `src/http-utils.js` — node:net:1
- `src/insights.js` — node:path:5, node:fs/promises:4
- `src/install.js` — node:path:3, node:fs/promises:1, node:os:2
- `src/ledger.js` — node:path:3, node:fs/promises:2
- `src/llm.js` — node:fs:2
- `src/mcp-client.js` — node:child_process:2, node:readline:3, node:events:1
- `src/mcp-http-client.js` — node:events:1
- `src/mcp.js` — node:path:3, node:fs/promises:2, node:crypto:1
- `src/media.js` — node:path:2, node:fs/promises:1, node:child_process:3
- `src/memory-candidates.js` — node:path:6, node:fs/promises:4, node:crypto:5
- `src/memory-evidence.js` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/memory-mirror.js` — node:path:8, node:fs/promises:6, node:os:7, node:fs:5
- `src/memory.js` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/model-registry.js` — node:path:4, node:fs/promises:3
- `src/otel-exporter.js` — node:path:7, node:fs/promises:6, node:crypto:5
- `src/path-guard.js` — node:path:1, node:fs:2
- `src/plugin-manager.js` — node:path:2, node:fs/promises:1
- `src/plugin-source.js` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/plugin-zip.js` — node:path:2, node:fs/promises:1, node:zlib:3
- `src/plugins.js` — node:path:2, node:fs/promises:1
- `src/ports.js` — node:child_process:5, node:net:4, node:util:6
- `src/process-utils.js` — node:child_process:1
- `src/produced-files.js` — node:path:2, node:fs/promises:1
- `src/project-profile.js` — node:path:5, node:fs/promises:4
- `src/recall-source.js` — node:path:7, node:fs/promises:6, node:fs:5
- `src/repl.js` — node:fs/promises:1211, node:readline:2
- `src/ripgrep.js` — node:path:3, node:fs/promises:2, node:child_process:1, node:url:4
- `src/sandbox.js` — node:child_process:3, node:os:4
- `src/session-append.js` — node:fs/promises:2
- `src/session-recall.js` — node:path:7, node:fs/promises:6
- `src/session-wal.js` — node:fs/promises:2
- `src/session.js` — node:path:4, node:fs/promises:2, node:crypto:3
- `src/shared-agents.js` — node:path:3, node:fs/promises:1, node:os:2
- `src/shell-command.js` — node:url:5
- `src/shell-runtime.js` — node:path:4, node:child_process:2, node:fs:3
- `src/skill-review.js` — node:path:5, node:fs/promises:4
- `src/skill-stage.js` — node:path:5, node:fs/promises:3, node:os:4
- `src/skills.js` — node:path:2, node:fs/promises:1
- `src/spaces.js` — node:path:7, node:fs/promises:6
- `src/subagent-store.js` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/system-prompt.js` — node:path:3, node:fs/promises:2
- `src/task-record.js` — node:path:6, node:fs/promises:5
- `src/todos.js` — node:fs/promises:2
- `src/tools.js` — node:path:5, node:fs/promises:4, node:child_process:2, node:fs:3, node:readline:6
- `src/tui.js` — node:path:3, node:os:2, node:fs:1, node:string_decoder:4
- `src/usage-recovery.js` — node:path:6, node:fs/promises:5
- `src/user-profile-facts.js` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/user-profile-usage.js` — node:path:2, node:fs/promises:1
- `src/user-profile.js` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/verify.js` — node:fs/promises:3, node:child_process:1, node:util:2
- `src/version.js` — node:path:6, node:child_process:4, node:fs:5, node:url:7
- `src/versions.js` — node:path:5, node:child_process:4
- `src/voice-player.js` — node:path:5, node:fs/promises:4, node:child_process:3
- `src/voice-proc.js` — node:path:6, node:fs/promises:5, node:child_process:3, node:fs:4
- `src/voice-recorder.js` — node:path:6, node:fs/promises:4, node:child_process:3, node:os:5
- `src/voice.js` — node:path:6, node:fs/promises:4, node:os:5
- `src/web-routes/agents.js` — node:path:10
- `src/web-routes/config.js` — node:path:12
- `src/web-routes/cron.js` — node:path:7, node:fs/promises:6
- `src/web-routes/extensions.js` — node:path:7
- `src/web-routes/models.js` — node:path:9
- `src/web-routes/sessions.js` — node:path:10
- `src/web-routes/tasks.js` — node:path:11
- `src/web-routes/voice.js` — node:path:7
- `src/web-routes/workspace.js` — node:path:9, node:fs/promises:8
- `src/web-server.js` — node:path:3, node:fs/promises:5, node:os:4, node:url:6, node:http:2
- `src/web.js` — node:crypto:2, node:net:3, node:dns/promises:1
- `src/workdir.js` — node:path:3, node:fs/promises:1, node:os:2
- `src/workspace-boundary.js` — node:path:5, node:fs:4
- `src/workspace-signature.js` — node:child_process:2, node:crypto:4, node:fs:3, node:util:5
- `src/workspace-state.js` — node:path:2, node:fs/promises:1
- `src/worktree.js` — node:path:3, node:fs/promises:2, node:child_process:1
- `start.js` — node:path:4, node:fs/promises:3, node:child_process:1, node:crypto:2, node:url:5

### Node 全局对象

| 全局 | 出现次数 | 说明 | 文件 |
| --- | ---: | --- | --- |
| `process` | 643 | process env/argv/stdout — replace with injected host object | `bin/geini.js`, `mcp/_lib/memory-store.mjs`, `mcp/_lib/server.mjs`, `mcp/_lib/sessions.mjs`, `mcp/fs-map.mjs`, `mcp/git.mjs`, `mcp/index.mjs`, `mcp/sysinfo.mjs`, `mcp/text.mjs`, `scripts/arch-check.mjs`, `scripts/build-cli.mjs`, `scripts/dep-health.mjs`, `scripts/insights-report.mjs`, `scripts/long-task-quality.mjs`, `scripts/memory-eval.mjs`, `scripts/memory-mirror.mjs`, `scripts/phase3-ab-report.mjs`, `scripts/phase3-ab-worker.mjs`, `scripts/phase3-ab.mjs`, `scripts/prompt-shadow.mjs`, `scripts/version.mjs`, `src/acp-runners.js`, `src/acp-stdio-client.js`, `src/acp-stdio.js`, `src/advisor.js`, `src/agent.js`, `src/assistant-cli.js`, `src/assistant-handoff-store.js`, `src/assistant-run-hub.js`, `src/assistant-run-store.js`, `src/assistant-worker-runtime.js`, `src/assistant-worktree.js`, `src/browser.js`, `src/cli.js`, `src/clipboard.js`, `src/config-command.js`, `src/config.js`, `src/cron-runner.js`, `src/cron-scheduler.js`, `src/cron.js`, `src/db-tools.js`, `src/digest.js`, `src/extension-add.js`, `src/forgotten.js`, `src/fs-atomic.js`, `src/history.js`, `src/hooks.js`, `src/host-tty.js`, `src/insights.js`, `src/install.js`, `src/ledger.js`, `src/llm.js`, `src/mcp-client.js`, `src/mcp-http-client.js`, `src/mcp.js`, `src/media.js`, `src/memory-candidates.js`, `src/memory-evidence.js`, `src/memory-mirror.js`, `src/memory.js`, `src/model-registry.js`, `src/otel-exporter.js`, `src/path-guard.js`, `src/plugin-command.js`, `src/plugin-manager.js`, `src/plugin-source.js`, `src/ports.js`, `src/process-utils.js`, `src/produced-files.js`, `src/recall-source.js`, `src/repl.js`, `src/ripgrep.js`, `src/runtime.js`, `src/sandbox.js`, `src/shared-agents.js`, `src/shell-command.js`, `src/shell-runtime.js`, `src/spaces.js`, `src/system-prompt.js`, `src/tail-stdin.js`, `src/task-record.js`, `src/tools.js`, `src/tui.js`, `src/user-profile-facts.js`, `src/user-profile.js`, `src/version.js`, `src/versions.js`, `src/voice-player.js`, `src/voice-proc.js`, `src/voice-recorder.js`, `src/web-routes/config.js`, `src/web-server.js`, `src/workspace-state.js`, `src/worktree.js`, `start.js`, `web/i18n-app-2.js`, `web/i18n-extra.js` |
| `Buffer` | 46 | Uint8Array / TextEncoder | `mcp/_lib/sessions.mjs`, `mcp/text.mjs`, `scripts/dep-health.mjs`, `src/acp.js`, `src/agent.js`, `src/assistant-handoff-store.js`, `src/cron.js`, `src/fs-atomic.js`, `src/http-utils.js`, `src/mcp.js`, `src/media.js`, `src/plugin-source.js`, `src/plugin-zip.js`, `src/process-utils.js`, `src/skill-stage.js`, `src/skills.js`, `src/voice.js`, `src/web-routes/workspace.js`, `src/web-server.js`, `src/web.js`, `start.js` |
| `__dirname` | 1 | fileURLToPath(import.meta.url) | `scripts/dep-health.mjs` |
| `__filename` | 1 | fileURLToPath(import.meta.url) | `scripts/dep-health.mjs` |

## 可移植性分层

### 无直接 node: 导入

`core/` 下的文件承诺浏览器/安卓可用；其余文件即便本身不 import `node:`，
也可能通过 `tools` / `runtime` 间接依赖 Node，不要直接搬进 WebView。

- `bin/geini.js`
- `core/advisor.js`
- `core/api-url.js`
- `core/assistant/budget.js`
- `core/assistant/context.js`
- `core/assistant/handoff.js`
- `core/assistant/loop.js`
- `core/assistant/plan.js`
- `core/assistant/prompt.js`
- `core/assistant/registry.js`
- `core/assistant/runs.js`
- `core/assistant/silence.js`
- `core/assistant/space.js`
- `core/assistant/state.js`
- `core/assistant/task-record.js`
- `core/assistant/timeline.js`
- `core/assistant/versions.js`
- `core/breaker.js`
- `core/budget.js`
- `core/chunks.js`
- `core/client.js`
- `core/commands.js`
- `core/compact.js`
- `core/completion-gate.js`
- `core/cron-idle.js`
- `core/diff.js`
- `core/digest-reduce.js`
- `core/goal.js`
- `core/guard.js`
- `core/highlight/code.js`
- `core/highlight/core.js`
- `core/highlight/index.js`
- `core/highlight/markdown.js`
- `core/highlight/markup.js`
- `core/i18n.js`
- `core/insights/aggregate.js`
- `core/insights/candidates.js`
- `core/insights/digest.js`
- `core/insights/effect.js`
- `core/insights/guards.js`
- `core/insights/lessons.js`
- `core/insights/memory-conflict.js`
- `core/insights/memory-evidence.js`
- `core/insights/memory-rank.js`
- `core/insights/metrics.js`
- `core/insights/render.js`
- `core/insights/signatures.js`
- `core/insights/tombstone.js`
- `core/insights/util.js`
- `core/ledger-render.js`
- `core/ledger.js`
- `core/mcp-env.js`
- `core/mcp-tool.js`
- `core/memory-mirror.js`
- `core/memory.js`
- `core/mermaid/canvas-ascii.js`
- `core/mermaid/canvas-svg.js`
- `core/mermaid/draw-boards.js`
- `core/mermaid/draw-charts.js`
- `core/mermaid/draw-flows.js`
- `core/mermaid/draw-graph.js`
- `core/mermaid/draw-plan.js`
- `core/mermaid/draw-plots.js`
- `core/mermaid/draw-seq.js`
- `core/mermaid/graph.js`
- `core/mermaid/index.js`
- `core/mermaid/layout.js`
- `core/mermaid/mindmap.js`
- `core/mermaid/palette.js`
- `core/mermaid/parse-blocks.js`
- `core/mermaid/parse-data.js`
- `core/mermaid/parse-flow.js`
- `core/mermaid/parse-plan.js`
- `core/mermaid/parse-seq.js`
- `core/mermaid/parse-uml.js`
- `core/mermaid/source.js`
- `core/mermaid/text.js`
- `core/mock.js`
- `core/model-probe.js`
- `core/model-registry.js`
- `core/otel.js`
- `core/parallel.js`
- `core/permissions.js`
- `core/progress.js`
- `core/protocol.js`
- `core/provenance.js`
- `core/providers/anthropic.js`
- `core/providers/dashscope.js`
- `core/providers/openai.js`
- `core/providers/responses.js`
- `core/providers/zai-agent.js`
- `core/question.js`
- `core/sandbox.js`
- `core/session/checkpoints.js`
- `core/session/events.js`
- `core/session/format.js`
- `core/session/repair.js`
- `core/shadow.js`
- `core/sse.js`
- `core/text/width.js`
- `core/tool-batch.js`
- `core/tool-output.js`
- `core/tool-pipeline.js`
- `core/tool-policy.js`
- `core/trace-export.js`
- `core/transcript.js`
- `core/tui/document.js`
- `core/tui/duration.js`
- `core/tui/frame.js`
- `core/tui/hit.js`
- `core/tui/keys.js`
- `core/tui/mermaid.js`
- `core/tui/mouse.js`
- `core/tui/palette.js`
- `core/tui/paste.js`
- `core/tui/progress.js`
- `core/tui/question.js`
- `core/tui/render.js`
- `core/tui/rows.js`
- `core/tui/segments.js`
- `core/tui/select.js`
- `core/tui/suggest.js`
- `core/tui/table.js`
- `core/tui/tabs.js`
- `core/tui/welcome.js`
- `core/tui/wordmark.js`
- `core/verify.js`
- `core/version.js`
- `core/voice.js`
- `mcp/_lib/server.mjs`
- `mcp/json.mjs`
- `mcp/memory.mjs`
- `mcp/session-recall.mjs`
- `src/advisor.js`
- `src/agent/request-runner.js`
- `src/agent/turn-gates.js`
- `src/api-url.js`
- `src/assistant-dispatch.js`
- `src/assistant-run-board.js`
- `src/assistant-run-executor.js`
- `src/assistant-run-permission.js`
- `src/assistant-run-plans.js`
- `src/assistant-tools.js`
- `src/assistant-worker.js`
- `src/assistant.js`
- `src/bash-output.js`
- `src/builtin-hooks.js`
- `src/commands.js`
- `src/compact.js`
- `src/cron-builtins.js`
- `src/cron-host.js`
- `src/cron-scheduler.js`
- `src/cron-tool.js`
- `src/dashscope.js`
- `src/extension-mentions.js`
- `src/extension-tool.js`
- `src/git-args.js`
- `src/goal-loop.js`
- `src/goal-tool.js`
- `src/host-tty.js`
- `src/mcp-client-shared.js`
- `src/mcp-extensions.js`
- `src/memory-tool.js`
- `src/model-commands.js`
- `src/model-probe.js`
- `src/openai.js`
- `src/permissions.js`
- `src/plugin-command.js`
- `src/question-tool.js`
- `src/recall-hints.js`
- `src/responses.js`
- `src/route-manage-tool.js`
- `src/route-tool.js`
- `src/runtime.js`
- `src/space-tool.js`
- `src/sse.js`
- `src/subagent-trace.js`
- `src/subagent.js`
- `src/tail-stdin.js`
- `src/tool-registry.js`
- `src/transcript.js`
- `src/tui-keys.js`
- `src/tui-render.js`
- `src/tui-select.js`
- `src/tui-suggest.js`
- `src/tui-tabs.js`
- `src/tui-touch.js`
- `src/tui-width.js`
- `src/usage-meter.js`
- `src/web-assistant-board.js`
- `src/web-commands.js`
- `src/web-dates.js`
- `src/web-router.js`
- `src/web-routes/assistant-runs.js`
- `src/web-tools.js`
- `src/worker-tools.js`
- `src/workspace-model.js`
- `src/zai-agent.js`
- `web/acp.js`
- `web/app.js`
- `web/base-url-menu.js`
- `web/block-actions.js`
- `web/clipboard.js`
- `web/cron-format.js`
- `web/cron-modal.js`
- `web/cron-pane.js`
- `web/dock-switch.js`
- `web/format.js`
- `web/head-clusters.js`
- `web/highlight.js`
- `web/i18n-app-2.js`
- `web/i18n-app.js`
- `web/i18n-extra-2.js`
- `web/i18n-extra.js`
- `web/i18n-patterns.js`
- `web/i18n-timeline.js`
- `web/i18n-workspaces.js`
- `web/i18n-zh-en-2.js`
- `web/i18n-zh-en.js`
- `web/i18n.js`
- `web/menu-place.js`
- `web/mermaid.js`
- `web/model-name.js`
- `web/model-registry.js`
- `web/panel.js`
- `web/paste-doc.js`
- `web/progress-view.js`
- `web/provider-tuning.js`
- `web/provider.js`
- `web/question.js`
- `web/raster.js`
- `web/select-menu.js`
- `web/status-bar.js`
- `web/theme.js`
- `web/time-menu.js`
- `web/timeline-view.js`
- `web/timeline.js`
- `web/view.js`
- `web/viewport.js`
- `web/voice.js`
- `web/workspace-board-view.js`
- `web/workspace-board.js`

### 需要 Node 适配器（CLI 侧保留）

- `mcp/_lib/args.mjs`
- `mcp/_lib/memory-store.mjs`
- `mcp/_lib/sessions.mjs`
- `mcp/_lib/symbols.mjs`
- `mcp/fs-map.mjs`
- `mcp/git.mjs`
- `mcp/http.mjs`
- `mcp/index.mjs`
- `mcp/sysinfo.mjs`
- `mcp/text.mjs`
- `scripts/arch-check.mjs`
- `scripts/build-cli.mjs`
- `scripts/dep-health.mjs`
- `scripts/insights-report.mjs`
- `scripts/long-task-quality.mjs`
- `scripts/memory-eval.mjs`
- `scripts/memory-mirror.mjs`
- `scripts/phase3-ab-report.mjs`
- `scripts/phase3-ab-worker.mjs`
- `scripts/phase3-ab.mjs`
- `scripts/prompt-shadow.mjs`
- `scripts/version.mjs`
- `src/acp-runners.js`
- `src/acp-stdio-client.js`
- `src/acp-stdio.js`
- `src/acp.js`
- `src/advisor-evidence.js`
- `src/agent.js`
- `src/artifacts.js`
- `src/assistant-cli.js`
- `src/assistant-config.js`
- `src/assistant-handoff-store.js`
- `src/assistant-merge.js`
- `src/assistant-run-hub.js`
- `src/assistant-run-store.js`
- `src/assistant-worker-runtime.js`
- `src/assistant-worktree.js`
- `src/browser.js`
- `src/cli.js`
- `src/clipboard.js`
- `src/config-command.js`
- `src/config.js`
- `src/cron-runner.js`
- `src/cron.js`
- `src/db-tools.js`
- `src/digest.js`
- `src/extension-add.js`
- `src/extensions.js`
- `src/folder-import.js`
- `src/forgotten.js`
- `src/fs-atomic.js`
- `src/history.js`
- `src/hooks.js`
- `src/http-utils.js`
- `src/insights.js`
- `src/install.js`
- `src/ledger.js`
- `src/llm.js`
- `src/mcp-client.js`
- `src/mcp-http-client.js`
- `src/mcp.js`
- `src/media.js`
- `src/memory-candidates.js`
- `src/memory-evidence.js`
- `src/memory-mirror.js`
- `src/memory.js`
- `src/model-registry.js`
- `src/otel-exporter.js`
- `src/path-guard.js`
- `src/plugin-manager.js`
- `src/plugin-source.js`
- `src/plugin-zip.js`
- `src/plugins.js`
- `src/ports.js`
- `src/process-utils.js`
- `src/produced-files.js`
- `src/project-profile.js`
- `src/recall-source.js`
- `src/repl.js`
- `src/ripgrep.js`
- `src/sandbox.js`
- `src/session-append.js`
- `src/session-recall.js`
- `src/session-wal.js`
- `src/session.js`
- `src/shared-agents.js`
- `src/shell-command.js`
- `src/shell-runtime.js`
- `src/skill-review.js`
- `src/skill-stage.js`
- `src/skills.js`
- `src/spaces.js`
- `src/subagent-store.js`
- `src/system-prompt.js`
- `src/task-record.js`
- `src/todos.js`
- `src/tools.js`
- `src/tui.js`
- `src/usage-recovery.js`
- `src/user-profile-facts.js`
- `src/user-profile-usage.js`
- `src/user-profile.js`
- `src/verify.js`
- `src/version.js`
- `src/versions.js`
- `src/voice-player.js`
- `src/voice-proc.js`
- `src/voice-recorder.js`
- `src/voice.js`
- `src/web-routes/agents.js`
- `src/web-routes/config.js`
- `src/web-routes/cron.js`
- `src/web-routes/extensions.js`
- `src/web-routes/models.js`
- `src/web-routes/sessions.js`
- `src/web-routes/tasks.js`
- `src/web-routes/voice.js`
- `src/web-routes/workspace.js`
- `src/web-server.js`
- `src/web.js`
- `src/workdir.js`
- `src/workspace-boundary.js`
- `src/workspace-signature.js`
- `src/workspace-state.js`
- `src/worktree.js`
- `start.js`

## 双端化建议

1. 纯逻辑继续沉到 `core/`：不 import `node:*`，不读 `process`，输入输出只走参数。
2. Node 能力（文件、进程、网络、会话落盘）收敛到 `src/adapters/`，浏览器侧用同样的接口接后端 API。
3. Web 端只依赖 `core/` + 一个 HTTP/SSE 传输层；安卓 App 复用同一份 `web/`（WebView/Capacitor/TWA）。
