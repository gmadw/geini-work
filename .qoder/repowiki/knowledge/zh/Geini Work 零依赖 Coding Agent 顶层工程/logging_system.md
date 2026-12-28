## 结论

本项目**没有**引入任何第三方日志框架（无 winston、pino、bunyan、log4js、debug 等依赖），也未定义统一的 logger 初始化模块或集中式 log sink。运行时的 stdout/stderr 输出全部使用 Node 内置的 `console.log` / `console.error`，没有任何结构化字段、分级（info/warn/error/debug）、文件写入或旋转逻辑。

## 证据

- 在 `src/**/*.ts` 范围内对 `console.` 的 grep 结果为 0 个匹配；核心业务代码 (`core/`, `src/`) 中不直接使用 `console.log`。CLI 侧与测试脚本则散落调用：
  - `start.ts` 的 `ensureRg({ log = console.log })`、`main(argv, { log = console.log })` 把 `console.log` 作为可替换参数注入，便于外部覆盖；这是唯一一处显式抽象了“log”的行为，但仍是裸函数。
  - `scripts/*.ts`、`test/*.ts` 广泛使用 `console.log` / `console.error` 打印测试结果与进度（例如 `test/harness.ts`、`test/redteam.ts`、`test/model-provider-keys.ts` 等均以 TAP 风格行输出）。
- 对 `process.env.DEBUG`、`process.env.LOG_*`、`GEINI_LOG` 等环境变量无任何引用。
- `package.json` 的 dependency 清单中不含任何日志相关包。

## 影响与现状

- **无层级控制**：无法按级别开关或过滤输出，所有 `console.log` 都会进入 stderr。
- **无结构化字段**：日志只是拼接字符串，下游不能按字段解析（JSON、KV 等均不支持）。这与项目强调的 structured tracing（OpenTelemetry，见 `core/otel.ts`、`src/otel-exporter.ts`）是两套完全独立的通道——tracing 走 OTEL SDK，运行期人类可读输出走 `console`。
- **无统一 sink**：不存在被全局导入的 logger 实例，新增日志需在各处直接写 `console.*`。

## 关键文件

- `start.ts` — CLI 启动入口，通过参数 `log = console.log` 暴露可替换的 log 形参。
- `src/install.ts` — 源码树内唯一一行 `console.log` 的调用位置。
- `test/*` — 测试套件统一使用 `console.log` / `console.error` 作为报告输出通道。

## 约束

仓库未提供针对日志的 lint、规则或文档约定；当前实现方式是事实上的约定：**生产代码避免使用 console，测试/脚本通过参数注入或直写 console 完成输出**。