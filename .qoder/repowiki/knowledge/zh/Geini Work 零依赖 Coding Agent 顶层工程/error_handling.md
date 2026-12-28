## 1. 使用的系统与模式

仓库不使用任何第三方 error 框架，采用“领域 `Error` 子类 + HTTP 层统一包装 + 内部函数 `ok/error` 返回值”的组合。

### 1.1 领域型 Error 子类

| 类 | 文件 | 额外字段 |
|---|---|---|
| `LlmError` | `core/providers/anthropic.ts` | `status`, `body` |
| `HttpError` | `src/http-utils.ts` | `status` |
| `AcpError` | `src/acp.ts` | `status` |
| `AcpRunnerError` | `src/acp-stdio-client.ts` | 无（仅 message）|
| `PermissionError` | `core/permissions.ts` | 构造函数接受 `{ blockedBy }` 选项 |
| `SpaceError` | `src/spaces.ts` | 未声明专用字段 |
| `FolderLimitError` | `src/folder-import.ts` | 未声明专用字段 |
| `RedirectError` | `src/web.ts` | 未声明专用字段 |

这些子类统一设置 `this.name = 'XxxError'` 便于 `instanceof` / `name` 判断。

### 1.2 HTTP 层统一策略 — `HttpError`

`src/http-utils.ts` 是 Web API 的错误规范中心：

- `HttpError(status, message)` —— 构造带 HTTP status 的异常。
- `sendJson(res, status, payload)` —— 统一响应格式。
- `readBody` / `readBytes` / `readJson` —— 超过 `MAX_BODY_BYTES` (1 MB) 时主动 `reject(new HttpError(413, ...))`。

API 路由只负责抛 `HttpError`，具体状态码散落在各业务逻辑中（参见 `src/web-server.ts` 中大量 `throw new HttpError(400, ...)`）。`readJson` 还会把 `JSON.parse` 抛出的 `Error` 包装成 `HttpError(400, ...)`。

### 1.3 顶层错误收敛点

**CLI (`src/cli.ts`)**：入口 `main()` 不包裹全局 try/catch；对个别可预期错误显式 catch：
- `--port` 段（约 L888）catch `EADDRINUSE`，输出提示后继续换端口或退出。
- `agent.close()` 的 otel 关闭错误写入 stderr（L346）。
- ACP runner 子进程启动失败（L730）打印 stderr。
- 通用退出码：`process.exitCode = 1` 出现在 `--mode` 非法、`version bump` 缺失版本等分支（L976~L1020、L1140）。

**Web Server (`src/web-server.ts`)**：以 `try { ... } catch (error)` 包围每条路由处理函数，再根据 `error instanceof HttpError` 区分——直接 `throw` 让 Node 走默认错误路径（500），而解析/校验失败被转成 `HttpError` 给下游消费（例如 L543 把 `readJson` 的解析错从 message 重新包装回 `HttpError(400, ...)`）。

**LLM Provider (`core/providers/anthropic.ts`)**：`LlmError` 由 provider 内部抛出，调用方在各自的 `core/client.ts`/provider 分发处 catch 并上抛为普通 `Error.message`；当前未在上层做统一 status→HTTP 映射。

### 1.4 内部函数的 `ok/error` 返回值约定

部分低层辅助函数不做 `throw`，而是返回对象：
- `core/digest-reduce.ts`：`{ ok: boolean, error: string, findings, notes }`，上层通过 `result.ok` 分支决定继续还是短路。
- `core/tool-pipeline.ts`：`is_error: boolean` 标志行。
- `core/web-security.ts`：`{ ok, status: number, error: string }`，由调用方转 HTTP 状态码。
- `core/assistant/runs.ts`：对原始 `raw.error` 做长度截断（`text(raw.error, 600)`）后再入库。

这种混合（throw vs 返回值）是**描述性事实**：高层 API 走 `throw`，底层纯函数/数据处理流水线走 `ok/error` 对象。