# geini 依赖体检报告

生成时间：2026-12-30T12:13:14.255Z
扫描范围：526 个 JS 文件（bin / src / core / scripts / web / mcp / start.ts / start.ts）

## 结论

- 运行时依赖：0（零依赖）
- optionalDependencies：0
- devDependencies：@types/node, typescript
- Node 内置模块：22 个，共 480 处 import
- core/ 文件：177 个，其中直接依赖 node: 的 0 个
- 无直接 node: 导入的文件：345 个；Node 耦合文件：180 个

> 零依赖策略不变：加速用的 Rust/napi 产物属于可选构建物，不写进 `dependencies`；
> 缺失时 CLI / Web 自动回退到纯 JS 实现。

## package.json 体检

| 字段 | 值 |
| --- | --- |
| name / version | `geini-work@3.13.1` |
| type | `module` |
| engines.node | `>=22.18.0` |
| bin | `geini` |
| dependencies | **无** |
| devDependencies | `@types/node`, `typescript` |
| optionalDependencies | **无** |

## Node 专属 API 清单

按模块汇总；`kind` 为 `node-only` 的模块在浏览器/安卓中必须换成宿主适配器。

| 模块 | 位置数 | 移植性 | 浏览器/安卓替代 | 用到的 API |
| --- | ---: | --- | --- | --- |
| `node:path` | 147 | **node-only** | POSIX path helpers in core | `basename`, `dirname`, `join`, `path`, `resolve`, `sep` |
| `node:fs/promises` | 128 | **node-only** | OPFS / server RPC | `*`, `access`, `appendFile`, `chmod`, `constants`, `copyFile`, `link`, `lstat`, `mkdir`, `mkdtemp`, `open`, `readFile`, `readdir`, `readlink`, `realpath`, `rename`, `rm`, `stat`, `statfs`, `symlink`, `unlink`, `utimes`, `writeFile` |
| `node:child_process` | 42 | **node-only** | Web Worker / server RPC | `exec`, `execFile`, `execFileSync`, `spawn`, `spawnSync` |
| `node:os` | 34 | **node-only** | navigator / server RPC | `homedir`, `hostname`, `os`, `tmpdir` |
| `node:fs` | 29 | **node-only** | OPFS / server RPC | `chmodSync`, `constants`, `copyFileSync`, `createReadStream`, `existsSync`, `mkdirSync`, `mkdtempSync`, `readFileSync`, `readdirSync`, `realpathSync`, `renameSync`, `rmSync`, `statSync`, `writeFileSync` |
| `node:crypto` | 27 | partial | Web Crypto (crypto.randomUUID, subtle.digest) | `createHash`, `randomBytes`, `randomUUID` |
| `node:url` | 26 | partial | URL + import.meta.url | `fileURLToPath`, `pathToFileURL` |
| `node:readline` | 8 | **node-only** | DOM input events | `createInterface`, `emitKeypressEvents`, `readline` |
| `node:process` | 7 | **node-only** | — | `process` |
| `node:net` | 6 | **node-only** | server-only | `isIP`, `net`, `type   AddressInfo` |
| `node:assert/strict` | 5 | **node-only** | — | `assert` |
| `node:util` | 4 | **node-only** | — | `promisify` |
| `node:http` | 3 | **node-only** | server-only | `http` |
| `node:dns/promises` | 2 | **node-only** | server RPC (DNS lookup) | `lookup`, `resolve` |
| `node:events` | 2 | **node-only** | — | `EventEmitter` |
| `node:module` | 2 | **node-only** | — | `createRequire` |
| `node:string_decoder` | 2 | partial | TextDecoder({ stream: true }) | `StringDecoder` |
| `node:zlib` | 2 | **node-only** | — | `inflateRawSync`, `zlib` |
| `node:async_hooks` | 1 | **node-only** | — | `AsyncLocalStorage` |
| `node:readline/promises` | 1 | **node-only** | DOM input events | `readline` |
| `node:sqlite` | 1 | **node-only** | — | `*` |
| `node:test` | 1 | **node-only** | — | `test` |

### 逐文件明细

- `bin/geini-cli.mjs` — node:path:9, node:fs:8, node:url:11, node:process:10
- `mcp/_lib/args.mts` — node:path:4
- `mcp/_lib/file-lock.mts` — node:path:7, node:fs/promises:4, node:os:6, node:crypto:5
- `mcp/_lib/memory-store.mts` — node:path:9, node:fs/promises:5, node:os:8, node:fs:6, node:crypto:7
- `mcp/_lib/sessions.mts` — node:path:8, node:fs/promises:5, node:os:7, node:fs:6, node:zlib:10
- `mcp/fs-map.mts` — node:path:5, node:fs/promises:4
- `mcp/git.mts` — node:child_process:5
- `mcp/http.mts` — node:net:5, node:dns/promises:6
- `mcp/index.mts` — node:path:8, node:fs/promises:5, node:os:7, node:crypto:6
- `mcp/sysinfo.mts` — node:path:6, node:fs/promises:8, node:child_process:7, node:os:5
- `mcp/text.mts` — node:fs/promises:4, node:crypto:5
- `scripts/ab-model-server.ts` — node:net:5, node:http:4
- `scripts/arch-check.ts` — node:path:5, node:fs/promises:4, node:url:6
- `scripts/build-cli.ts` — node:path:3, node:child_process:1, node:fs:2, node:url:4
- `scripts/build-npm-package.ts` — node:path:9, node:child_process:5, node:fs:6, node:url:10
- `scripts/dep-health.ts` — node:path:2, node:fs/promises:1, node:url:3
- `scripts/fix-specifiers.ts` — node:path:7, node:fs/promises:6, node:url:8
- `scripts/gate.ts` — node:path:9, node:fs/promises:8, node:child_process:7, node:url:11, node:process:10
- `scripts/insights-report.ts` — node:path:5, node:fs/promises:4, node:url:6
- `scripts/lever-fixtures.ts` — node:path:39, node:child_process:38, node:fs:37, node:url:40, node:assert/strict:13, node:assert/strict:36, node:test:12
- `scripts/lever-worker-grade.ts` — node:path:5, node:fs/promises:4, node:child_process:3, node:process:6
- `scripts/long-task-quality.ts` — node:path:5, node:fs/promises:3, node:os:4, node:assert/strict:2
- `scripts/memory-eval.ts` — node:path:7, node:fs/promises:6, node:url:8
- `scripts/memory-mirror.ts` — node:path:13, node:url:14
- `scripts/package-smoke.ts` — node:path:14, node:path:204, node:fs/promises:12, node:fs/promises:203, node:child_process:10, node:child_process:202, node:os:13, node:fs:11, node:url:15, node:url:205, node:assert/strict:167, node:assert/strict:201, node:module:168
- `scripts/phase3-ab-report.ts` — node:path:11, node:fs:10, node:url:13, node:process:12
- `scripts/phase3-ab-worker.ts` — node:path:6, node:fs/promises:3, node:os:5, node:fs:62, node:crypto:4, node:url:8, node:process:7
- `scripts/phase3-ab.ts` — node:path:11, node:fs/promises:10, node:child_process:13, node:url:14, node:process:12
- `scripts/phase3-lever-worker.ts` — node:path:9, node:fs/promises:7, node:os:8, node:url:11, node:process:10
- `scripts/prompt-shadow.ts` — node:path:10, node:fs/promises:8, node:os:9
- `scripts/version.ts` — node:path:4, node:fs:3
- `src/aci-tools.ts` — node:path:5, node:fs/promises:4
- `src/acp-host-bridge.ts` — node:path:10, node:fs/promises:9, node:crypto:8
- `src/acp-runners.ts` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/acp-spawn.ts` — node:path:7, node:child_process:5, node:fs:6
- `src/acp-stdio-client.ts` — node:fs/promises:2, node:readline:1
- `src/acp-stdio.ts` — node:readline:1
- `src/acp.ts` — node:net:2, node:http:1
- `src/advisor-evidence.ts` — node:path:4, node:fs/promises:3, node:child_process:2, node:util:5
- `src/agent.ts` — node:path:54, node:fs:56, node:crypto:55
- `src/artifacts.ts` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/aspect-verifiers.ts` — node:path:3, node:fs/promises:2
- `src/assistant-cli.ts` — node:readline:4
- `src/assistant-config.ts` — node:path:5, node:fs/promises:4
- `src/assistant-dispatch.ts` — node:path:5, node:fs/promises:6
- `src/assistant-handoff-store.ts` — node:path:7, node:fs/promises:6
- `src/assistant-merge.ts` — node:path:5, node:fs/promises:4
- `src/assistant-run-hub.ts` — node:path:4
- `src/assistant-run-store.ts` — node:path:5, node:fs/promises:4
- `src/assistant-worker-runtime.ts` — node:path:5
- `src/assistant-worktree.ts` — node:path:7, node:fs/promises:6, node:child_process:5
- `src/atomic-json.ts` — node:path:5, node:fs/promises:4, node:crypto:6
- `src/atomic-write.ts` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/browser.ts` — node:path:1, node:child_process:2
- `src/clean-refinement.ts` — node:fs/promises:2
- `src/cli.ts` — node:path:14, node:fs/promises:627, node:url:13
- `src/clipboard-image.ts` — node:path:7, node:fs/promises:5, node:child_process:4, node:os:6
- `src/clipboard.ts` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/config-command.ts` — node:fs/promises:3, node:readline:2, node:readline/promises:1
- `src/config.ts` — node:path:6, node:fs/promises:3, node:os:5, node:crypto:4
- `src/cron-lock.ts` — node:path:8, node:fs/promises:6, node:crypto:7
- `src/cron-runner.ts` — node:fs/promises:4, node:crypto:5
- `src/cron.ts` — node:path:3, node:fs/promises:2
- `src/data-map.ts` — node:path:5, node:fs/promises:4, node:crypto:6
- `src/data-survey.ts` — node:path:6, node:fs/promises:5, node:fs:4, node:string_decoder:7
- `src/dataset-command.ts` — node:path:2
- `src/dataset.ts` — node:path:3, node:os:2
- `src/db-tools.ts` — node:path:6, node:fs/promises:5, node:sqlite:23
- `src/digest.ts` — node:path:6, node:fs/promises:5
- `src/directory-swap.ts` — node:path:10, node:fs/promises:8, node:os:9, node:crypto:7
- `src/edit-diagnostics.ts` — node:path:3, node:fs:2
- `src/execution.ts` — node:child_process:2
- `src/extension-add.ts` — node:path:5, node:fs/promises:3, node:os:4
- `src/extensions.ts` — node:path:2, node:fs/promises:1
- `src/file-edit-tools.ts` — node:path:3, node:fs/promises:2
- `src/file-lock.ts` — node:path:11, node:fs/promises:8, node:os:10, node:crypto:9
- `src/folder-import.ts` — node:path:1, node:fs/promises:2
- `src/forgotten.ts` — node:path:6, node:fs/promises:5
- `src/fs-atomic.ts` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/handoff-audit.ts` — node:fs/promises:2
- `src/history.ts` — node:path:1, node:fs/promises:2
- `src/hooks.ts` — node:path:3, node:fs/promises:2, node:child_process:1
- `src/http-utils.ts` — node:net:1
- `src/insights.ts` — node:path:6, node:fs/promises:5
- `src/install.ts` — node:path:4, node:fs/promises:2, node:os:3, node:fs:1
- `src/ledger.ts` — node:path:3, node:fs/promises:2
- `src/llm.ts` — node:fs:2
- `src/mcp-client.ts` — node:child_process:2, node:readline:3, node:events:1
- `src/mcp-http-client.ts` — node:events:1
- `src/mcp.ts` — node:path:3, node:fs/promises:2, node:crypto:1
- `src/media.ts` — node:path:2, node:fs/promises:1, node:child_process:3
- `src/memory-candidates.ts` — node:path:4, node:fs/promises:5
- `src/memory-evidence.ts` — node:path:6, node:fs/promises:5
- `src/memory-io.ts` — node:path:8, node:fs/promises:7, node:async_hooks:9
- `src/memory-mirror.ts` — node:path:8, node:fs/promises:6, node:os:7, node:fs:5
- `src/memory.ts` — node:fs/promises:1
- `src/model-registry.ts` — node:path:4, node:fs/promises:3
- `src/node-runtime.ts` — node:child_process:4
- `src/otel-exporter.ts` — node:path:8, node:fs/promises:7, node:crypto:6
- `src/path-guard.ts` — node:path:1, node:fs:2
- `src/plugin-manager.ts` — node:path:2, node:fs/promises:1
- `src/plugin-source.ts` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/plugin-zip.ts` — node:path:2, node:fs/promises:1, node:zlib:3
- `src/plugins.ts` — node:path:2, node:fs/promises:1
- `src/policy-command.ts` — node:path:2
- `src/policy.ts` — node:path:4, node:fs:3
- `src/ports.ts` — node:child_process:5, node:net:4, node:util:6
- `src/process-utils.ts` — node:child_process:1
- `src/produced-files.ts` — node:path:2, node:fs/promises:1
- `src/project-profile.ts` — node:path:5, node:fs/promises:4
- `src/recall-source.ts` — node:path:7, node:fs/promises:6, node:fs:5
- `src/repl.ts` — node:fs/promises:1233, node:readline:2
- `src/retrieval-gateway.ts` — node:path:6, node:fs/promises:5
- `src/ripgrep.ts` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3, node:url:5
- `src/sandbox.ts` — node:child_process:3, node:os:4
- `src/self-correction.ts` — node:path:10, node:fs/promises:9, node:child_process:8
- `src/session-append.ts` — node:fs/promises:2
- `src/session-recall.ts` — node:path:7, node:fs/promises:6
- `src/session-wal.ts` — node:fs/promises:1
- `src/session.ts` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/shared-agents.ts` — node:path:3, node:fs/promises:1, node:os:2
- `src/shell-command.ts` — node:fs:5, node:url:6
- `src/shell-runtime.ts` — node:path:4, node:child_process:2, node:fs:3
- `src/skill-candidates.ts` — node:path:7, node:fs/promises:4, node:os:6, node:crypto:5
- `src/skill-insights.ts` — node:path:5, node:fs/promises:4
- `src/skill-review.ts` — node:path:5, node:fs/promises:4
- `src/skill-stage.ts` — node:path:5, node:fs/promises:3, node:os:4
- `src/skills.ts` — node:path:2, node:fs/promises:1, node:url:3
- `src/sop-store.ts` — node:path:5, node:fs/promises:4
- `src/spaces.ts` — node:path:7, node:fs/promises:6
- `src/startup.ts` — node:path:4, node:fs/promises:3, node:child_process:1, node:crypto:2, node:url:5
- `src/state-card.ts` — node:path:4, node:fs/promises:3
- `src/subagent-store.ts` — node:path:7, node:fs/promises:5, node:crypto:6
- `src/supervision-evidence.ts` — node:fs/promises:4, node:child_process:3
- `src/supervision-inbox.ts` — node:path:5, node:fs/promises:4
- `src/supervision-review.ts` — node:path:4, node:fs/promises:3
- `src/supervision-scan.ts` — node:path:5, node:fs/promises:4
- `src/supervision-store-read.ts` — node:path:4, node:fs/promises:3
- `src/symbol-tools.ts` — node:path:3, node:fs/promises:2
- `src/system-prompt.ts` — node:path:3, node:fs/promises:2
- `src/tabular-query.ts` — node:path:7, node:fs/promises:6, node:fs:5, node:readline:8
- `src/task-record.ts` — node:path:6, node:fs/promises:5
- `src/todos.ts` — node:fs/promises:2
- `src/tools.ts` — node:path:6, node:fs/promises:5, node:child_process:3, node:fs:4, node:readline:7
- `src/ts-strip.ts` — node:module:5
- `src/tui-paste.ts` — node:path:4, node:os:3, node:fs:2
- `src/tui.ts` — node:string_decoder:2
- `src/unassigned-session.ts` — node:os:4
- `src/unassigned-workspace.ts` — node:path:5, node:fs/promises:6
- `src/usage-recovery.ts` — node:path:6, node:fs/promises:5
- `src/user-profile-facts.ts` — node:path:4, node:fs/promises:2, node:child_process:1, node:os:3
- `src/user-profile-recent.ts` — node:path:7, node:fs/promises:5, node:os:6
- `src/user-profile-usage.ts` — node:path:2, node:fs/promises:1
- `src/user-profile.ts` — node:path:3, node:fs/promises:1, node:crypto:2
- `src/verify-evidence.ts` — node:fs/promises:2
- `src/verify.ts` — node:fs/promises:4, node:child_process:2, node:util:3
- `src/version.ts` — node:path:6, node:child_process:4, node:fs:5, node:url:7
- `src/versions.ts` — node:path:5, node:child_process:4
- `src/voice-player.ts` — node:path:5, node:fs/promises:4, node:child_process:3
- `src/voice-proc.ts` — node:path:6, node:fs/promises:5, node:child_process:3, node:fs:4
- `src/voice-recorder.ts` — node:path:6, node:fs/promises:4, node:child_process:3, node:os:5
- `src/voice.ts` — node:path:6, node:fs/promises:4, node:os:5
- `src/web-routes/agents.ts` — node:path:10
- `src/web-routes/config.ts` — node:path:17
- `src/web-routes/cron.ts` — node:path:7, node:fs/promises:6
- `src/web-routes/extensions.ts` — node:path:8
- `src/web-routes/models.ts` — node:path:9
- `src/web-routes/sessions.ts` — node:path:12
- `src/web-routes/tasks.ts` — node:path:12
- `src/web-routes/voice.ts` — node:path:7
- `src/web-routes/workspace.ts` — node:path:13, node:fs/promises:11, node:os:12
- `src/web-server.ts` — node:path:3, node:fs/promises:5, node:os:4, node:url:6, node:http:2
- `src/web.ts` — node:crypto:2, node:net:3, node:dns/promises:1
- `src/workdir.ts` — node:path:3, node:fs/promises:1, node:os:2
- `src/workspace-boundary.ts` — node:path:5, node:fs:4
- `src/workspace-roots.ts` — node:path:3, node:fs/promises:2
- `src/workspace-signature.ts` — node:child_process:2, node:fs:3, node:crypto:4, node:util:5
- `src/workspace-state.ts` — node:path:2, node:fs/promises:1
- `src/worktree.ts` — node:path:3, node:fs/promises:2, node:child_process:1
- `start.ts` — node:path:2, node:child_process:1, node:url:3

### Node 全局对象

| 全局 | 出现次数 | 说明 | 文件 |
| --- | ---: | --- | --- |
| `process` | 865 | process env/argv/stdout — replace with injected host object | `bin/geini-cli.mjs`, `bin/geini.ts`, `mcp/_lib/file-lock.mts`, `mcp/_lib/memory-store.mts`, `mcp/_lib/server.mts`, `mcp/_lib/sessions.mts`, `mcp/fs-map.mts`, `mcp/git.mts`, `mcp/index.mts`, `mcp/sysinfo.mts`, `mcp/text.mts`, `scripts/arch-check.ts`, `scripts/build-cli.ts`, `scripts/build-npm-package.ts`, `scripts/dep-health.ts`, `scripts/fix-specifiers.ts`, `scripts/gate.ts`, `scripts/guard-raw-npm-pack.ts`, `scripts/insights-report.ts`, `scripts/lever-fixtures.ts`, `scripts/lever-worker-grade.ts`, `scripts/long-task-quality.ts`, `scripts/memory-eval.ts`, `scripts/memory-mirror.ts`, `scripts/package-smoke.ts`, `scripts/phase3-ab-report.ts`, `scripts/phase3-ab-worker.ts`, `scripts/phase3-ab.ts`, `scripts/phase3-lever-worker.ts`, `scripts/prompt-shadow.ts`, `scripts/version.ts`, `src/aci-tools.ts`, `src/acp-host-bridge.ts`, `src/acp-runners.ts`, `src/acp-spawn.ts`, `src/acp-stdio-client.ts`, `src/acp-stdio.ts`, `src/acp.ts`, `src/advisor.ts`, `src/agent.ts`, `src/aspect-verifiers.ts`, `src/assistant-cli.ts`, `src/assistant-handoff-store.ts`, `src/assistant-run-hub.ts`, `src/assistant-run-store.ts`, `src/assistant-worker-runtime.ts`, `src/assistant-worktree.ts`, `src/atomic-json.ts`, `src/atomic-write.ts`, `src/browser.ts`, `src/cli.ts`, `src/clipboard-image.ts`, `src/clipboard.ts`, `src/config-command.ts`, `src/config.ts`, `src/cron-lock.ts`, `src/cron-runner.ts`, `src/cron-scheduler.ts`, `src/cron.ts`, `src/dataset-command.ts`, `src/dataset.ts`, `src/db-tools.ts`, `src/digest.ts`, `src/directory-swap.ts`, `src/extension-add.ts`, `src/extensions.ts`, `src/file-lock.ts`, `src/fs-atomic.ts`, `src/history.ts`, `src/hooks.ts`, `src/host-tty.ts`, `src/insights.ts`, `src/install.ts`, `src/ledger.ts`, `src/llm.ts`, `src/mcp-client.ts`, `src/mcp-http-client.ts`, `src/mcp.ts`, `src/media.ts`, `src/memory-candidates.ts`, `src/memory-command.ts`, `src/memory-mirror.ts`, `src/model-call-accounting.ts`, `src/model-registry.ts`, `src/node-runtime.ts`, `src/otel-exporter.ts`, `src/path-guard.ts`, `src/plugin-command.ts`, `src/plugin-manager.ts`, `src/plugin-source.ts`, `src/policy-command.ts`, `src/ports.ts`, `src/process-utils.ts`, `src/produced-files.ts`, `src/profile-command.ts`, `src/recall-source.ts`, `src/repl-interrupt.ts`, `src/repl.ts`, `src/ripgrep.ts`, `src/runtime.ts`, `src/sandbox.ts`, `src/sdk.ts`, `src/self-correction.ts`, `src/shared-agents.ts`, `src/shell-command.ts`, `src/shell-runtime.ts`, `src/skill-candidates.ts`, `src/skill-command.ts`, `src/skill-insights.ts`, `src/skills.ts`, `src/sop-store.ts`, `src/spaces.ts`, `src/startup.ts`, `src/supervise-tool.ts`, `src/system-prompt.ts`, `src/tail-stdin.ts`, `src/task-record.ts`, `src/tools.ts`, `src/ts-strip.ts`, `src/tui.ts`, `src/unassigned-workspace.ts`, `src/user-profile-facts.ts`, `src/user-profile-recent.ts`, `src/user-profile.ts`, `src/version.ts`, `src/versions.ts`, `src/voice-player.ts`, `src/voice-proc.ts`, `src/voice-recorder.ts`, `src/web-routes/config.ts`, `src/web-server.ts`, `src/workspace-roots.ts`, `src/workspace-state.ts`, `src/worktree.ts`, `start.ts`, `web/i18n-app-2.ts`, `web/i18n-extra.ts` |
| `Buffer` | 64 | Uint8Array / TextEncoder | `mcp/_lib/sessions.mts`, `mcp/text.mts`, `scripts/ab-model-server.ts`, `scripts/dep-health.ts`, `scripts/lever-worker-grade.ts`, `scripts/package-smoke.ts`, `src/acp.ts`, `src/agent.ts`, `src/assistant-handoff-store.ts`, `src/clipboard-image.ts`, `src/cron.ts`, `src/data-survey.ts`, `src/dataset.ts`, `src/fs-atomic.ts`, `src/http-utils.ts`, `src/mcp.ts`, `src/media.ts`, `src/plugin-source.ts`, `src/plugin-zip.ts`, `src/process-utils.ts`, `src/skill-stage.ts`, `src/skills.ts`, `src/startup.ts`, `src/supervision-store-read.ts`, `src/tabular-query.ts`, `src/voice.ts`, `src/web-routes/workspace.ts`, `src/web-server.ts`, `src/web.ts` |
| `__dirname` | 1 | fileURLToPath(import.meta.url) | `scripts/dep-health.ts` |
| `__filename` | 1 | fileURLToPath(import.meta.url) | `scripts/dep-health.ts` |

## 可移植性分层

### 无直接 node: 导入

`core/` 下的文件承诺浏览器/安卓可用；其余文件即便本身不 import `node:`，
也可能通过 `tools` / `runtime` 间接依赖 Node，不要直接搬进 WebView。

- `bin/geini.ts`
- `core/ab-metrics.ts`
- `core/ab-stats.ts`
- `core/aci-config.ts`
- `core/advisor.ts`
- `core/api-url.ts`
- `core/aspect-verifiers.ts`
- `core/assistant/budget.ts`
- `core/assistant/context.ts`
- `core/assistant/handoff-audit.ts`
- `core/assistant/handoff.ts`
- `core/assistant/loop.ts`
- `core/assistant/plan.ts`
- `core/assistant/prompt.ts`
- `core/assistant/registry.ts`
- `core/assistant/runs.ts`
- `core/assistant/silence.ts`
- `core/assistant/sop.ts`
- `core/assistant/space.ts`
- `core/assistant/state.ts`
- `core/assistant/supervision.ts`
- `core/assistant/task-record.ts`
- `core/assistant/timeline.ts`
- `core/assistant/versions.ts`
- `core/best-of-n.ts`
- `core/breaker.ts`
- `core/budget.ts`
- `core/chunks.ts`
- `core/client.ts`
- `core/commands.ts`
- `core/compact.ts`
- `core/completion-gate.ts`
- `core/compute-policy.ts`
- `core/config-patch.ts`
- `core/cron-idle.ts`
- `core/data-map.ts`
- `core/dataset.ts`
- `core/datetime.ts`
- `core/diff.ts`
- `core/digest-reduce.ts`
- `core/edit-feedback.ts`
- `core/exec-backend.ts`
- `core/goal.ts`
- `core/guard.ts`
- `core/highlight/code.ts`
- `core/highlight/core.ts`
- `core/highlight/index.ts`
- `core/highlight/markdown.ts`
- `core/highlight/markup.ts`
- `core/i18n.ts`
- `core/insights/aggregate.ts`
- `core/insights/candidates.ts`
- `core/insights/digest.ts`
- `core/insights/effect.ts`
- `core/insights/guards.ts`
- `core/insights/lessons.ts`
- `core/insights/memory-conflict.ts`
- `core/insights/memory-evidence.ts`
- `core/insights/memory-rank.ts`
- `core/insights/memory-write-policy.ts`
- `core/insights/metrics.ts`
- `core/insights/render.ts`
- `core/insights/repairs.ts`
- `core/insights/signatures.ts`
- `core/insights/skill-candidates.ts`
- `core/insights/skill-draft.ts`
- `core/insights/skill-usage.ts`
- `core/insights/tombstone.ts`
- `core/insights/util.ts`
- `core/json-query.ts`
- `core/ledger-render.ts`
- `core/ledger.ts`
- `core/levers.ts`
- `core/math-expr.ts`
- `core/mcp-builtin.ts`
- `core/mcp-env.ts`
- `core/mcp-tool.ts`
- `core/memory-mirror.ts`
- `core/memory.ts`
- `core/mermaid/canvas-ascii.ts`
- `core/mermaid/canvas-svg.ts`
- `core/mermaid/draw-boards.ts`
- `core/mermaid/draw-charts.ts`
- `core/mermaid/draw-flows.ts`
- `core/mermaid/draw-graph.ts`
- `core/mermaid/draw-plan.ts`
- `core/mermaid/draw-plots.ts`
- `core/mermaid/draw-seq.ts`
- `core/mermaid/graph.ts`
- `core/mermaid/index.ts`
- `core/mermaid/layout.ts`
- `core/mermaid/mindmap.ts`
- `core/mermaid/palette.ts`
- `core/mermaid/parse-blocks.ts`
- `core/mermaid/parse-data.ts`
- `core/mermaid/parse-flow.ts`
- `core/mermaid/parse-plan.ts`
- `core/mermaid/parse-seq.ts`
- `core/mermaid/parse-uml.ts`
- `core/mermaid/source.ts`
- `core/mermaid/text.ts`
- `core/mock.ts`
- `core/model-probe.ts`
- `core/model-registry.ts`
- `core/otel.ts`
- `core/parallel.ts`
- `core/permissions.ts`
- `core/policy.ts`
- `core/progress.ts`
- `core/protocol.ts`
- `core/provenance.ts`
- `core/providers/anthropic.ts`
- `core/providers/dashscope.ts`
- `core/providers/openai.ts`
- `core/providers/responses.ts`
- `core/providers/tool-args.ts`
- `core/providers/zai-agent.ts`
- `core/question.ts`
- `core/retrieval-gateway.ts`
- `core/sandbox.ts`
- `core/session/checkpoints.ts`
- `core/session/events.ts`
- `core/session/format.ts`
- `core/session/repair.ts`
- `core/shadow.ts`
- `core/sse.ts`
- `core/state-card.ts`
- `core/static-diagnostics.ts`
- `core/stream-errors.ts`
- `core/support-verifier.ts`
- `core/symbols.ts`
- `core/tabular-query.ts`
- `core/text-tool-fallback.ts`
- `core/text/width.ts`
- `core/thinking-families.ts`
- `core/thinking-profile-base.ts`
- `core/thinking-profiles.ts`
- `core/thinking.ts`
- `core/tool-aci.ts`
- `core/tool-activity.ts`
- `core/tool-batch.ts`
- `core/tool-output.ts`
- `core/tool-pipeline.ts`
- `core/tool-policy.ts`
- `core/tool-probe.ts`
- `core/tool-result.ts`
- `core/tool-schema-coerce.ts`
- `core/tool-schema.ts`
- `core/trace-export.ts`
- `core/transcript.ts`
- `core/tui/document.ts`
- `core/tui/duration.ts`
- `core/tui/frame.ts`
- `core/tui/hit.ts`
- `core/tui/keys.ts`
- `core/tui/mermaid.ts`
- `core/tui/mouse.ts`
- `core/tui/palette.ts`
- `core/tui/paste.ts`
- `core/tui/progress.ts`
- `core/tui/question.ts`
- `core/tui/render.ts`
- `core/tui/rows.ts`
- `core/tui/segments.ts`
- `core/tui/select.ts`
- `core/tui/suggest.ts`
- `core/tui/table.ts`
- `core/tui/tabs.ts`
- `core/tui/welcome.ts`
- `core/tui/wordmark.ts`
- `core/usage-heal.ts`
- `core/usage-tracker.ts`
- `core/verify.ts`
- `core/version.ts`
- `core/voice.ts`
- `core/web-security.ts`
- `core/working-memory.ts`
- `core/workspace-roots.ts`
- `mcp/_lib/server.mts`
- `mcp/_lib/symbols.mts`
- `mcp/json.mts`
- `mcp/memory.mts`
- `mcp/session-recall.mts`
- `scripts/guard-raw-npm-pack.ts`
- `scripts/lever-model-scenario.ts`
- `scripts/lever-runners.ts`
- `scripts/phase3-ab-pairwise.ts`
- `src/acp-question.ts`
- `src/advisor.ts`
- `src/agent/mode-control.ts`
- `src/agent/request-runner.ts`
- `src/agent/turn-gates.ts`
- `src/agent/working-memory.ts`
- `src/api-url.ts`
- `src/assistant-run-board.ts`
- `src/assistant-run-executor.ts`
- `src/assistant-run-permission.ts`
- `src/assistant-run-plans.ts`
- `src/assistant-tools.ts`
- `src/assistant-worker.ts`
- `src/assistant.ts`
- `src/bash-output.ts`
- `src/best-of-n.ts`
- `src/builtin-hooks.ts`
- `src/commands.ts`
- `src/compact.ts`
- `src/cron-builtins.ts`
- `src/cron-grant.ts`
- `src/cron-host.ts`
- `src/cron-schedule.ts`
- `src/cron-scheduler.ts`
- `src/cron-tool.ts`
- `src/dashscope.ts`
- `src/data-tools.ts`
- `src/extension-mentions.ts`
- `src/extension-tool.ts`
- `src/git-args.ts`
- `src/git-branch.ts`
- `src/goal-loop.ts`
- `src/goal-tool.ts`
- `src/host-tty.ts`
- `src/mcp-client-shared.ts`
- `src/mcp-extensions.ts`
- `src/mcp-trust-command.ts`
- `src/memory-command.ts`
- `src/memory-history.ts`
- `src/memory-tool.ts`
- `src/memory-write.ts`
- `src/model-call-accounting.ts`
- `src/model-commands.ts`
- `src/model-probe.ts`
- `src/model-summarizer.ts`
- `src/online-repairs.ts`
- `src/openai.ts`
- `src/permissions.ts`
- `src/plugin-command.ts`
- `src/profile-command.ts`
- `src/question-tool.ts`
- `src/recall-hints.ts`
- `src/repl-branch.ts`
- `src/repl-interrupt.ts`
- `src/repl-voice.ts`
- `src/responses.ts`
- `src/route-manage-tool.ts`
- `src/route-tool.ts`
- `src/runtime.ts`
- `src/sdk.ts`
- `src/skill-command.ts`
- `src/sop-runner.ts`
- `src/sop-tool.ts`
- `src/space-tool.ts`
- `src/sse.ts`
- `src/subagent-trace.ts`
- `src/subagent.ts`
- `src/subdirs-command.ts`
- `src/supervise-tool.ts`
- `src/supervision-act.ts`
- `src/supervision-loop.ts`
- `src/tail-stdin.ts`
- `src/tool-context-proxy.ts`
- `src/tool-registry.ts`
- `src/transcript.ts`
- `src/tui-branch.ts`
- `src/tui-keys.ts`
- `src/tui-render.ts`
- `src/tui-select.ts`
- `src/tui-suggest.ts`
- `src/tui-tabs.ts`
- `src/tui-touch.ts`
- `src/tui-width.ts`
- `src/usage-meter.ts`
- `src/verifier-client.ts`
- `src/web-assistant-board.ts`
- `src/web-auth.ts`
- `src/web-commands.ts`
- `src/web-dates.ts`
- `src/web-router.ts`
- `src/web-routes/assistant-runs.ts`
- `src/web-routes/branch.ts`
- `src/web-routes/subdirs.ts`
- `src/web-task-stream.ts`
- `src/web-tools.ts`
- `src/worker-tools.ts`
- `src/working-memory-probe.ts`
- `src/workspace-model.ts`
- `src/zai-agent.ts`
- `web/acp.ts`
- `web/advisor-command.ts`
- `web/app.ts`
- `web/base-url-menu.ts`
- `web/block-actions.ts`
- `web/clipboard.ts`
- `web/cron-format.ts`
- `web/cron-modal.ts`
- `web/cron-pane.ts`
- `web/dock-switch.ts`
- `web/focus-nav.ts`
- `web/format.ts`
- `web/head-clusters.ts`
- `web/highlight.ts`
- `web/i18n-app-2.ts`
- `web/i18n-app.ts`
- `web/i18n-branch.ts`
- `web/i18n-extra-2.ts`
- `web/i18n-extra.ts`
- `web/i18n-patterns.ts`
- `web/i18n-timeline.ts`
- `web/i18n-workspaces.ts`
- `web/i18n-zh-en-2.ts`
- `web/i18n-zh-en.ts`
- `web/i18n.ts`
- `web/mcp-trust.ts`
- `web/menu-place.ts`
- `web/mermaid.ts`
- `web/model-name.ts`
- `web/model-registry.ts`
- `web/panel.ts`
- `web/paste-doc.ts`
- `web/paste-image.ts`
- `web/progress-view.ts`
- `web/provider-detect.ts`
- `web/provider-thinking.ts`
- `web/provider-tuning.ts`
- `web/provider.ts`
- `web/question.ts`
- `web/raster.ts`
- `web/request-gate.ts`
- `web/select-menu.ts`
- `web/status-bar.ts`
- `web/stream-recovery.ts`
- `web/submit-rollback.ts`
- `web/theme.ts`
- `web/thread-bar.ts`
- `web/time-menu.ts`
- `web/timeline-view.ts`
- `web/timeline.ts`
- `web/tool-pairing.ts`
- `web/view.ts`
- `web/viewport.ts`
- `web/voice.ts`
- `web/workspace-board-view.ts`
- `web/workspace-board.ts`
- `web/workspace-dialog.ts`
- `web/workspace-dirs.ts`
- `web/workspace-subs-box.ts`

### 需要 Node 适配器（CLI 侧保留）

- `bin/geini-cli.mjs`
- `mcp/_lib/args.mts`
- `mcp/_lib/file-lock.mts`
- `mcp/_lib/memory-store.mts`
- `mcp/_lib/sessions.mts`
- `mcp/fs-map.mts`
- `mcp/git.mts`
- `mcp/http.mts`
- `mcp/index.mts`
- `mcp/sysinfo.mts`
- `mcp/text.mts`
- `scripts/ab-model-server.ts`
- `scripts/arch-check.ts`
- `scripts/build-cli.ts`
- `scripts/build-npm-package.ts`
- `scripts/dep-health.ts`
- `scripts/fix-specifiers.ts`
- `scripts/gate.ts`
- `scripts/insights-report.ts`
- `scripts/lever-fixtures.ts`
- `scripts/lever-worker-grade.ts`
- `scripts/long-task-quality.ts`
- `scripts/memory-eval.ts`
- `scripts/memory-mirror.ts`
- `scripts/package-smoke.ts`
- `scripts/phase3-ab-report.ts`
- `scripts/phase3-ab-worker.ts`
- `scripts/phase3-ab.ts`
- `scripts/phase3-lever-worker.ts`
- `scripts/prompt-shadow.ts`
- `scripts/version.ts`
- `src/aci-tools.ts`
- `src/acp-host-bridge.ts`
- `src/acp-runners.ts`
- `src/acp-spawn.ts`
- `src/acp-stdio-client.ts`
- `src/acp-stdio.ts`
- `src/acp.ts`
- `src/advisor-evidence.ts`
- `src/agent.ts`
- `src/artifacts.ts`
- `src/aspect-verifiers.ts`
- `src/assistant-cli.ts`
- `src/assistant-config.ts`
- `src/assistant-dispatch.ts`
- `src/assistant-handoff-store.ts`
- `src/assistant-merge.ts`
- `src/assistant-run-hub.ts`
- `src/assistant-run-store.ts`
- `src/assistant-worker-runtime.ts`
- `src/assistant-worktree.ts`
- `src/atomic-json.ts`
- `src/atomic-write.ts`
- `src/browser.ts`
- `src/clean-refinement.ts`
- `src/cli.ts`
- `src/clipboard-image.ts`
- `src/clipboard.ts`
- `src/config-command.ts`
- `src/config.ts`
- `src/cron-lock.ts`
- `src/cron-runner.ts`
- `src/cron.ts`
- `src/data-map.ts`
- `src/data-survey.ts`
- `src/dataset-command.ts`
- `src/dataset.ts`
- `src/db-tools.ts`
- `src/digest.ts`
- `src/directory-swap.ts`
- `src/edit-diagnostics.ts`
- `src/execution.ts`
- `src/extension-add.ts`
- `src/extensions.ts`
- `src/file-edit-tools.ts`
- `src/file-lock.ts`
- `src/folder-import.ts`
- `src/forgotten.ts`
- `src/fs-atomic.ts`
- `src/handoff-audit.ts`
- `src/history.ts`
- `src/hooks.ts`
- `src/http-utils.ts`
- `src/insights.ts`
- `src/install.ts`
- `src/ledger.ts`
- `src/llm.ts`
- `src/mcp-client.ts`
- `src/mcp-http-client.ts`
- `src/mcp.ts`
- `src/media.ts`
- `src/memory-candidates.ts`
- `src/memory-evidence.ts`
- `src/memory-io.ts`
- `src/memory-mirror.ts`
- `src/memory.ts`
- `src/model-registry.ts`
- `src/node-runtime.ts`
- `src/otel-exporter.ts`
- `src/path-guard.ts`
- `src/plugin-manager.ts`
- `src/plugin-source.ts`
- `src/plugin-zip.ts`
- `src/plugins.ts`
- `src/policy-command.ts`
- `src/policy.ts`
- `src/ports.ts`
- `src/process-utils.ts`
- `src/produced-files.ts`
- `src/project-profile.ts`
- `src/recall-source.ts`
- `src/repl.ts`
- `src/retrieval-gateway.ts`
- `src/ripgrep.ts`
- `src/sandbox.ts`
- `src/self-correction.ts`
- `src/session-append.ts`
- `src/session-recall.ts`
- `src/session-wal.ts`
- `src/session.ts`
- `src/shared-agents.ts`
- `src/shell-command.ts`
- `src/shell-runtime.ts`
- `src/skill-candidates.ts`
- `src/skill-insights.ts`
- `src/skill-review.ts`
- `src/skill-stage.ts`
- `src/skills.ts`
- `src/sop-store.ts`
- `src/spaces.ts`
- `src/startup.ts`
- `src/state-card.ts`
- `src/subagent-store.ts`
- `src/supervision-evidence.ts`
- `src/supervision-inbox.ts`
- `src/supervision-review.ts`
- `src/supervision-scan.ts`
- `src/supervision-store-read.ts`
- `src/symbol-tools.ts`
- `src/system-prompt.ts`
- `src/tabular-query.ts`
- `src/task-record.ts`
- `src/todos.ts`
- `src/tools.ts`
- `src/ts-strip.ts`
- `src/tui-paste.ts`
- `src/tui.ts`
- `src/unassigned-session.ts`
- `src/unassigned-workspace.ts`
- `src/usage-recovery.ts`
- `src/user-profile-facts.ts`
- `src/user-profile-recent.ts`
- `src/user-profile-usage.ts`
- `src/user-profile.ts`
- `src/verify-evidence.ts`
- `src/verify.ts`
- `src/version.ts`
- `src/versions.ts`
- `src/voice-player.ts`
- `src/voice-proc.ts`
- `src/voice-recorder.ts`
- `src/voice.ts`
- `src/web-routes/agents.ts`
- `src/web-routes/config.ts`
- `src/web-routes/cron.ts`
- `src/web-routes/extensions.ts`
- `src/web-routes/models.ts`
- `src/web-routes/sessions.ts`
- `src/web-routes/tasks.ts`
- `src/web-routes/voice.ts`
- `src/web-routes/workspace.ts`
- `src/web-server.ts`
- `src/web.ts`
- `src/workdir.ts`
- `src/workspace-boundary.ts`
- `src/workspace-roots.ts`
- `src/workspace-signature.ts`
- `src/workspace-state.ts`
- `src/worktree.ts`
- `start.ts`

## 双端化建议

1. 纯逻辑继续沉到 `core/`：不 import `node:*`，不读 `process`，输入输出只走参数。
2. Node 能力（文件、进程、网络、会话落盘）收敛到 `src/adapters/`，浏览器侧用同样的接口接后端 API。
3. Web 端只依赖 `core/` + 一个 HTTP/SSE 传输层；安卓 App 复用同一份 `web/`（WebView/Capacitor/TWA）。
