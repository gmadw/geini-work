## 1. 方案概览

本工程使用 **npm + TypeScript + Bun 打包** 管理依赖，核心策略是**刻意保持零运行时第三方依赖**：

- 包描述文件：`package.json`（根目录）
- 锁文件：`package-lock.json`（存在根目录，仅锁定 devDependencies）
- 包管理器：npm（`scripts` 中直接调用 `node scripts/*.ts`，构建用 Bun 打单文件二进制）
- 类型定义与编译器以 `devDependencies` 声明：`@types/node`、`typescript`。

`dependencies`、`optionalDependencies` 均为空对象；官方 README 与 `package.json` description / ADR 统一自称「zero-dependency CLI and web coding agent」。运行期全部能力来自 **Node 22+ 内置模块**；浏览器端（`web/`）通过 OPFS / server RPC / DOM 适配器替换 `node:` 导入。`docs/dependency-health.md` 明确写入「零依赖策略不变：加速用的 Rust/napi 产物属于可选构建物，不写进 dependencies；缺失时 CLI / Web 自动回退到纯 JS 实现。」

## 2. 关键文件与脚本

| 文件 | 角色 |
|---|---|
| `package.json` | 唯一依赖清单：`devDependencies` 仅列 `@types/node` (`22.20.8`) 与 `typescript` (`7.1.2`)；`engines.node = ">=22.18.0"`；`type: "module"`；`bin.geini` 指向 `bin/geini.ts`；`exports` 暴露 `./core/*`、`./sdk`；`files` 精确裁剪发布内容 |
| `package-lock.json` | 锁定上述两个 devDependency 的确切版本 |
| `tsconfig.json` | `target ES2023`、`module: NodeNext`、`lib: [ES2023, DOM, DOM.Iterable]`、`verbatimModuleSyntax`、`allowImportingTsExtensions: true`、`paths` 映射 `/core/* → ./core/*`；`include` 覆盖 `bin`、`core`、`src`、`web`、`mcp`、`scripts`、`test`、`start.ts` |
| `scripts/dep-health.ts` | 扫描源码中的 `import 'node:*'` / dynamic import / require，产出依赖体检报告（见 `docs/dependency-health.md`），维护 Node-only 模块清单及浏览器适配备注 |
| `scripts/build-cli.ts` | 用 Bun 为目标平台编译单文件可执行程序（geini.exe / geini-linux-* / geini-macos-*），并把 `package.json` 中的 `version` 注入为 `src/version.js` 的兜底值；未安装 bun 时降级提示 `node bin/geini.js <参数>` |
| `scripts/gate.ts` | CI 门禁脚本：解析 `package.json.scripts` 拆出 verify/typecheck/specifiers/arch/memory-eval/long-task-quality/prompt-shadow 步骤并串行执行，任一步失败即退出非 0 |
| `scripts/arch-check.ts` | 架构约束检查（配合 `gate`） |
| `scripts/fix-specifiers.ts` | 规范校验与修复（`npm run specifiers:check`） |
| `scripts/version.ts` | 版本号读取、验证、递增（`version:check` / `version:bump`） |
| `docs/dependency-health.md` | 自动生成文本报告，汇总 package.json 字段、`node:` 模块按 API 级别汇总、每文件明细（当前 431 个 JS 文件，其中 149 个耦合 Node API） |
| `bin/geini.ts` | 单一命令分发入口 |

## 3. 架构与约定

### 3.1 依赖分层（运行时 vs 开发时）

- **运行时依赖 = 0**。无任何第三方库进入生产包体。
- 运行期可用的全部模块均为 `node:` 前置内置模块，被集中列举并审计于 `docs/dependency-health.md` 的「Node 专属 API 清单」表格，涵盖 `path`、`fs`、`fs/promises`、`child_process`、`os`、`crypto`、`url`、`readline`、`net`、`process`、`util`、`dns/promises`、`events`、`http`、`zlib`、`assert/strict`、`module`、`sqlite`、`string_decoder` 等。
- `core/` 子包本身不直接引入 `node:` —— 报告中「core/ 文件：143 个，其中直接依赖 node: 的 0 个」。需要系统能力的 `core/` 代码通过宿主侧适配器（browser/server RPC）接入，使 core 成为纯函数层。

### 3.2 依赖健康度静态审计流程

`scripts/dep-health.ts` 导出 `collect()` 与 `scanSource()`，walk `bin` / `src` / `core` / `scripts` / `web` / `mcp` 六个目录 + `start.ts`，匹配四种模式：`import x from 'node:xxx'`、`import 'node:xxx'`、`import('node:xxx')`、`require('node:xxx')`；同时用正则探测全局 `process` / `Buffer` / `__dirname` / `__filename`。`PORTABILITY` 映射把每个 `node:` 模块标注为 `kind: 'node-only' | 'partial'` 并给出 `adapter`（如 `OPFS / server RPC`、`Web Worker / server RPC`、`navigator / server RPC`）。最终输出 markdown 报表写入 `docs/dependency-health.md`（报告头部记录生成时间与扫描范围，便于 diff 发现回归）。该脚本通过 npm 脚本 `"dep-health": "node scripts/dep-health.ts"` 暴露。

### 3.3 构建产物的依赖注入方式

`scripts/build-cli.ts` 在编译期读取 `package.json` 的 `version` 写入 `dist` 下的单文件产物中（注释说明：单文件产物里没有磁盘上的 package.json，因此需做注入），并通过 `TARGETS` 表按 host/target 组合选择对应目标。

## 4. 约定与约束

### 已观察到的约定

- 新增第三方运行时依赖需同步修改三处：`package.json` 的 `dependencies`、`docs/dependency-health.md` 的 Node 清单（或重新生成）、`scripts/dep-health.ts` 的 `PORTABILITY` / `SCAN_DIRS`。
- 新增需要 Node API 的代码时，应在 `docs/dependency-health.md` 的逐行明细表中体现（由 `dep-health.ts` 的 `perFile` 映射驱动）；若希望 `core/` 继续零 Node 依赖，则需在宿主层提供适配。
- 版本号只通过 `package.json` 的 `version` 维护，再由 `scripts/version.ts` 与 `build-cli.ts` 复用。
- 发布内容由 `package.json` 的 `files` 数组精确裁剪（仅 `bin`、`src`、`core`、`web`、`mcp`、`start.ts`、`start.cmd`、`README.md`、`CHANGELOG.md`、`LICENSE`）——`node_modules`、`package-lock.json`、`dist` 等均排除在外。
- 浏览器兼容边界以 `docs/dependency-health.md` 中每行的 `adapter` 列为契约：标 `kind: node-only` 的模块不可直接运行于浏览器/安卓。

### 经工具/脚本实际强制的规则

- **禁止在运行时引入非 `node:` 的外部包**：这是由 `scripts/dep-health.ts` 的扫描范围 + `docs/dependency-health.md` 的「运行时依赖：0」断言构成的约束，违反会立刻体现在生成的报告中；该规则在 `docs/dependency-health.md` 中以「零依赖策略不变」明确表述。
- **Node 版本下限受引擎声明约束**：`package.json.engines.node = ">=22.18.0"`，CLI 启动器也做 Node 版本检查（`geini.cmd` / `start.cmd` 入口旁说明）。TypeScript 目标为 `ES2023`，不得随意退回早于 Node 22.18 的行为语义。
- **TypeScript verbatim module syntax 开启**：`tsconfig.json` 中 `verbatimModuleSyntax: true`、`noEmit: true`（仅类型检查）、`skipLibCheck: true`，要求 import/export 必须显式且符合 ESM 语法。
- **`/core/*` 路径别名**：`tsconfig.json.paths` 将 `"/core/*"` 指向 `./core/*`，是内部模块引用的统一前缀约定。
- **CI 门禁**：`npm run gate`（`scripts/gate.ts`）聚合 `arch`、`dep-health`、`specifiers:check`、`typecheck`、`memory:eval`、`long-task-quality`、`prompt-shadow` 等步骤，作为 PR 合入前的依赖相关守卫；gate 从 `package.json.scripts` 动态解析待跑命令，任一子步骤非 0 退出码即整体失败。
