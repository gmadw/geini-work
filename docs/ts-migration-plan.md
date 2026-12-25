# geini-work TypeScript 迁移计划

- **状态**：待评审（W0 尚未执行）
- **状态**：已完成（2026-12-25，W0–W6 与文档收口全部落地；原 `D:\AI\geini-work` 全程只读未改动）
- **产出目录**：`D:\AI\geini-work_ts`
- **制定日期**：2026-12-25

## 1. 裁决

**采用「原地渐进 TS + Node 原生类型剥离运行 + `tsc --noEmit` 门禁」**：不做一次性全量重写，不引入构建步骤，不加运行时依赖。

- **源文件原地改名**：`.js → .ts`、`.mjs → .mts`，目录布局与模块粒度不变 → 全仓 117 处 `import.meta.url` 的相对深度天然保持不变，不需要路径重定基。
- **运行时**：Node ≥ 22.18 原生剥离类型直接运行 `.ts`（本机 Node 22.23.2，`process.features.typescript === "strip"`；探针实测 `node bin/geini.ts --version` 输出 `geini work 2.0.0`，无需 flag）。
- **类型门禁**：`typescript@7.1.2`、`@types/node@22.20.8` 只进 `devDependencies`，`dependencies` 保持 `{}`。`tsconfig` 采用 `allowJs + checkJs:false + noEmit + erasableSyntaxOnly + verbatimModuleSyntax + allowImportingTsExtensions`：已迁移的 `.ts` 与未迁移的 `.js` 可在同一模块图共存，按依赖顺序逐波迁移。
- **浏览器侧零构建**：`web/` 与 `/core/*` 由 `src/web-server.ts` 静态服务时用 Node 内置 `module.stripTypeScriptTypes(code, { mode: 'strip' })` 即时剥离成 JS 下发；`.js` 请求找不到文件时回落同名 `.ts`，所以 core 与 web 可分开波次迁移。
- **发布路径不变**：仍走 `bun build --compile`（bun 1.3.14 实测可直接打包 `.ts` 入口：290 模块 / 103ms → 2.0MB 可运行 bundle）。
- **已知代价**：类型剥离使每个 Node 进程冷启动从 65ms → 123ms（+58ms，×1.89，5 次均值）。W0 记录基准，W6 复测；超过门槛（§8）则启用备用路线（`tsc` emit 到 `dist/` 只作启动产物，源码仍是唯一真源）。

## 2. 范围与非目标

**范围**：`bin/geini.js`、`start.js`、`core/`（130）、`src/`（168）、`web/`（45）、`mcp/`（15，`.mjs→.mts`）、`scripts/`（12）、`test/`（27）、`package.json`（scripts/bin/main/engines/files/devDependencies）、根启动器（`geini` / `geini.cmd` / `geini-web.cmd` / `start.cmd`）、结构守卫与配套脚本（arch-check、dep-health、version、build-cli 等）、`AGENTS.md` / `README*.md` / `docs/` 的路径与约定更新。

**非目标**：
- 不改任何运行时行为：CLI 参数与退出码、Web API、SSE/`WEB_EVENTS`、会话 JSONL/WAL 格式、MCP 协议、账本字段、配置文件格式一律冻结。
- 不拆超限文件、不改分层、不加功能、不换运行时依赖、不引入 tsx/ts-node/打包器。
- `skills/` 内技能与示例脚本（如 `skills/skill-creator/scripts/lint-skill.js`，仅 1 个文件）保持 JS。
- `test/fixtures/*.mjs`（18 个）保持 `.mjs`：它们由 MCP 发现逻辑按 `.mjs` 扩展名拉起，是夹具不是产品源码。
- `D:\AI\geini-work_termux` 独立目录不在本次范围；`D:\AI\geini-work` 全程只读作参照。

## 3. 证据基线（2026-12-25 实测）

### 3.1 规模与探针错误

探针方法：把当前工作树复制到临时目录 → 机械改名 `.js→.ts` / `.mjs→.mts` → 用正则重写相对导入说明符 → `tsc -p tsconfig.probe.json --pretty false`（TS 7.1.2，`module: nodenext`，`strict:false`，`lib: es2023+dom`，`types: node`）。

| 目录 | 文件 | 行数 | tsc 错误（strict:false） | 要点 |
|---|---:|---:|---:|---|
| `core/` | 130 | 18,493 | 447 | 平台无关；8 个模块被浏览器直接加载 |
| `src/` | 168 | 34,072 | 2,652 | `agent.ts` 1,082 为最大单点 |
| `web/` | 45 | 14,072 | 106 | DOM 代码 |
| `mcp/` | 15 | 3,319 | 80 | `.mjs → .mts` |
| `scripts/` | 12 | 1,954 | 0 | 守卫/工具脚本 |
| `test/` | 27 | 31,448 | 1,809 | `verify.js` 28,474 行、1,606 错 |
| `start.js` + `bin/` | 2 | 252 | 6 | 入口 |
| **合计** | **399** | **103,610** | **5,100** | 另有 `skills/` 1 个脚本未计入 |

- 错误码分布（strict:false）：TS2339 **4040**（去重 `file × type × prop` = **1369**；主因 JS 类只在构造函数 `this.x = ...` 赋值，TS 不推断类字段）、TS2353 311、TS2739 253、TS2554 153、TS2551 99。
- Top 文件：`test/verify.ts` 1606、`src/agent.ts` 1082、`src/cli.ts` 157、`src/tui.ts` 128、`src/acp-stdio-client.ts` 124、`src/extensions.ts` 111、`src/assistant-run-board.ts` 104。
- `strict:true`：**14,865** errors（TS7006 参数隐式 any 5804、TS2339 4546、TS7005 609、TS7031 529…）。`tsc 7.1.2` 全量检查约 **1.2s**（Go 版编译器）。

### 3.2 机械面与路径敏感面

- 相对导入 1021 行，**全部带显式扩展名**（0 行裸导入）→ 机械重写可行；探针 codemod 共改写 1335 处说明符。
- `import.meta.url` 117 处：`src` 8、`test` 92、`scripts` 15，`core`/`web`/`mcp` 为 0。原地迁移不改深度 → 这 117 处不用改。
- 非导入的 `.js/.mjs` 路径字面量 464 行：`test/verify.js` 357、`scripts/arch-check.mjs` 34、`scripts/phase3-ab-worker.mjs` 10、`scripts/version.mjs` 8、`test/session-replay.js` 7、`test/long-task-p1.js` 6、`src/install.js` 5、`src/web-server.js` 4 等 → 逐点按语义适配，不做盲替换。
- 关键点位（`path:line`）：
  - 浏览器入口：`web/index.html:1029` `<script type="module" src="/app.js">`；`web/` 有 11 行 `from '/core/*.js'`（app、dock-switch、model-registry、progress-view、provider-thinking、provider-tuning、status-bar、timeline）。
  - 静态服务：`src/web-server.js:74-75` `WEB_ROOT`/`CORE_ROOT`；`:271-282` MIME 表（无 `.ts`）；`:295-296` `staticStamp()` 硬编码 `.js` 文件名清单；`:314-315` `serveIndex` 按 `(\/(?:app|view|format)\.js)` 加 `?v=stamp`。
  - MCP 发现：`src/mcp.js:296` `entry.name.endsWith('.mjs')`（`<cwd>/mcp/*.mjs` 用 `process.execPath` 拉起，`:309`）。
  - 入口/安装：`src/cli.js:1100-1103` `repoRoot` 与 `../bin/geini.js`；`src/install.js:130,201`；`src/shell-command.js:7` `./tail-stdin.js`；`src/version.js:21` `PROJECT_ROOT = ..`。
  - 守卫脚本：`scripts/arch-check.mjs:9-10` `SCAN_DIRS` / `SCAN_EXTS = {'.js','.mjs'}`；`:17-48` `OVERSIZE_BUDGET` 键为 `.js/.mjs` 文件名；`:124` 解析候选 `${base}.js/.mjs/index.js`。`scripts/dep-health.mjs:6-8` `SCAN_DIRS`/`SCAN_FILES=['start.js']`/`EXTENSIONS`。`scripts/build-cli.mjs:8` `entry = bin/geini.js`。
  - 测试：`test/verify.js:12740-12744` `entry: bin/geini.js has no shebang`。

### 3.3 平台与工具链实测

- Node v22.23.2（`process.features.typescript = strip`）；npm 10.9.8（registry npmmirror）；`typescript` latest 7.1.2；`@types/node@22` latest 22.20.8；bun 1.3.14 可用；`vendor/rg/rg.exe` 存在。
- TS 7.1.2 选项探针全部通过：`erasableSyntaxOnly`、`verbatimModuleSyntax`、`allowImportingTsExtensions`（noEmit）、`rewriteRelativeImportExtensions`（emit 时 `import './a.ts'` → `'./a.js'`）。
- 启动耗时（`--version`，5 次均值）：JS 65ms → TS 123ms；`NODE_COMPILE_CACHE` 对 TS 剥离无加速（120ms）。
- `module.stripTypeScriptTypes('const x: number = 1', { mode: 'strip' })` 可用（输出 `const x         = 1`），首次调用会在 stderr 打一条 `ExperimentalWarning`。
- 结构守卫：`node scripts/arch-check.mjs` 0 违规（359 文件 / 901 依赖边 / 32 个超限基线；`AGENTS.md` 行数清单本身已有 15 处不一致，属人工维护漂移）。
- 测试基线（忠实副本，含 `.git`、`vendor/rg`）：**809 passed / 1 failed**；失败用例 `mcp: 内置只读服务器握手，且工具真实可用`（输入 `'./  (0 dirs)'` 不匹配 `/└──|├──/`）在当前工作树直接复现，判为**迁移前既有失败**，W0 记录归档、不混入迁移。

### 3.4 现有硬约束（迁移必须保持）

`dependencies` 为空；纯 ESM；`bin/geini.*` 首行无 shebang；`core/` 不得 import `node:*`、不得出现 `process`/`require(`；`src/*` shim 与 `core/` 同实现；新增文件 ≤350 行、超限基线只减不增；无人值守权限闸门相关断言（`test/verify.js` 枚举 `src/` 所有 `new Agent(` 宿主）。这些由 `npm run arch` 与 `test/verify.js` 守卫，迁移中必须继续 0 违规。

## 4. 候选与取舍

| | **A. 原地 TS + Node 类型剥离（采用）** | **B. tsc 编译到 `dist/` 运行** | **C. 保留 `.js` + JSDoc `checkJs`** |
|---|---|---|---|
| 机制 | 原地改名 `.ts/.mts`；相对说明符 `.ts`；`node` 直跑；`tsc --noEmit` 门禁；浏览器端服务时剥离 | 源码原地 `.ts`，`tsc` emit 到 `dist/`（`rewriteRelativeImportExtensions`），复制 web 静态资源，启动走 `dist/` | 不改扩展名，开启 `checkJs` 与 JSDoc |
| owner | 每个源文件；工具链 `tsconfig.json` + `scripts/fix-specifiers.mjs` | 构建脚本 + `src/paths` 层 | 无 |
| 最大代价 | 每进程 +58ms；Node ≥22.18；仅可擦除语法；web 端依赖实验 API（一条 ExperimentalWarning） | 路径重定基：`src/web-server.js:74-75`、`src/version.js:21`、`src/ripgrep.js:45`、`src/shell-command.js:7`、`src/cli.js:1100-1103`、`src/install.js:130,201`、`mcp` 发现、`start.js`、`package.json files`、`staticStamp`、web 静态资源复制、测试 ROOT；dev 每次要 build；Termux 设备需构建或分发产物 | 不满足"TS 编码项目"目标；无 TS 声明语法 |
| 失效条件 | 启动门禁不过 / Termux Node <22.18 / `stripTypeScriptTypes` 被移除 | — | — |
| 恢复成本 | 低：git 回到上一波，旧目录原样可用 | 中 | — |

**取舍理由**：本项目是零依赖、从源码直跑的 CLI，117 处 `import.meta.url` 与 `src` 仅 8 处路径常量都建立在"源文件 = 运行文件"的布局上，方案 B 的成本集中在重排这一点上，而它换来的只有启动时间；A 保留了布局、零构建与 Termux 直跑能力，启动代价是可测的门禁项，且门禁不过时可局部启用 B 的构建步骤（§8）作兜底。C 不满足目标，仅作为最弱替代列出。

## 5. 采用合同（迁移规则）

- **R1 扩展名与布局**：Node 侧源码 `.js→.ts`、`.mjs→.mts`，目录结构、文件名（除扩展名）不变；`web/` 同样 `.ts`，`web/index.html`、`style.css` 等静态资源文件名不变。
- **R2 导入说明符**：相对导入一律写真实扩展名（`.ts` / `.mts`；未迁移文件保持 `.js`）。新增 `scripts/fix-specifiers.mjs`：扫描 `bin src core web mcp scripts test start.ts` 的相对说明符，按磁盘存在性重写（目标 `.ts` 存在用 `.ts`，否则保留 `.js`），支持 `--check`（CI/arch-check 复用）。
- **R3 可擦除语法**：`erasableSyntaxOnly: true`。禁 `enum`、`namespace`、构造函数参数属性（`constructor(private x)`）、`import =`。类字段必须在类体里显式声明——这正是 4040 个 TS2339 的解法，不能靠参数属性。
- **R4 类型导入**：`verbatimModuleSyntax: true`，类型专用导入必须 `import type`，否则剥离后会残留不存在的运行时导入。
- **R5 类型松→严**：每波完成判据 = 该波文件在 `strict:false` 下 0 error。禁止用 `@ts-nocheck` / `@ts-ignore` 作为默认通过手段（确需例外须带原因注释并登记清单）；禁止为了过类型而改运行时逻辑。`any`/`unknown` 允许作为初始宽松类型。`strict` 全量（14,865 errors）单列为 S2/S3 后续阶段，不阻塞主线（是否纳入本轮见 §10）。
- **R6 行为等价 oracle**：每波结束 `node test/verify.js`（可先 `--grep` 相关组，波末跑全量）+ `npm run arch` 0 违规；现有断言不得修改，只有路径字面量随迁移更新。
- **R7 依赖与版本**：`dependencies` 保持 `{}`；`devDependencies` 仅 `typescript@7.1.2`、`@types/node@22.20.8`（与 engines 下限对齐，锁精确版本）；`engines.node` 从 `>=22.0.0` 提到 `>=22.18.0`；提交 lockfile。
- **R8 回滚**：新旧目录并行，`D:\AI\geini-work` 只读；副本新建分支（如 `ts-migration`），W0 基线提交快照，之后每波一个 commit；某波失败 `git reset --hard` 回上一波即可。无持久数据迁移（会话/配置/账本格式未变），无在途任务。
- **R9 启动器**：根启动器、`install.js`、`cli.js` 入口统一指向 `bin/geini.ts`；`start.cmd` / `start.js` 的 Node 版本检查从 major≥22 改为 `>=22.18`；22.6–22.17 的设备退化为 `--experimental-strip-types` 参数（launcher 里检测后补 `NODE_OPTIONS` 或直接加 flag）。

## 6. 工具链与配置（W0 产出）

`tsconfig.json` 草案（已按 TS 7.1.2 探针验证）：

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "types": ["node"],
    "allowJs": true,
    "checkJs": false,
    "noEmit": true,
    "strict": false,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "skipLibCheck": true
  },
  "include": [
    "bin/**/*.ts", "core/**/*.ts", "src/**/*.ts", "web/**/*.ts",
    "mcp/**/*.mts", "scripts/**/*.ts", "test/**/*.ts", "start.ts"
  ]
}
```

- `lib` 同时含 DOM：`core/` 实测用到 `window`(26)/`document`(11)/`fetch`/`URL`；平台无关约束继续由 `test/verify.js` 的源码扫描守卫，不靠 lib 隔离。
- `package.json`：`engines.node >=22.18.0`；`devDependencies` 加 `typescript 7.1.2` + `@types/node 22.20.8`；`bin` → `bin/geini.ts`，`main` → `src/cli.ts`；scripts 更新：`verify` 链 8 个测试文件改 `.ts`、`arch`/`bench`/`build:cli`/`memory:*` 等路径改 `.ts`，新增 `"typecheck": "tsc -p tsconfig.json --noEmit"`、`"typecheck:strict": "tsc -p tsconfig.json --noEmit --strict"`、`"specifiers:check": "node scripts/fix-specifiers.mjs --check"`。
- 更新 `scripts/arch-check`：`SCAN_EXTS` 增 `.ts/.mts`；`resolveLocal` 候选增 `.ts/.mts`；`OVERSIZE_BUDGET` 键改为迁移后的文件名（行数基线按迁移后文件物理行数重测并同步 `AGENTS.md`）。`scripts/dep-health`：`EXTENSIONS`/`SCAN_FILES` 同步。
- 新增 `scripts/fix-specifiers.mjs`（一次性迁移工具 + `--check` 守卫）。

## 7. 迁移波次（含退出判据）

### W0 基线固定与工具链（不改源码）
1. 复制 `D:\AI\geini-work` 工作树到 `D:\AI\geini-work_ts`（含 `.git`、`vendor/`；排除 `.impeccable/ agents/ context/ memory/ messages/ todo/ .agent_history/ .office-claw/ node_modules/ dist/ .tmp*`）；`git switch -c ts-migration`，提交 baseline 快照（含 79 项未提交变更）。
2. 安装 devDeps；写入 `tsconfig.json`、`scripts/fix-specifiers.mjs`；扩展 arch-check/dep-health 兼容双扩展；记录基线数字：verify（809/1）、arch（0）、dep-health、启动耗时、bench。
3. **退出判据**：未迁移状态下 `node test/verify.js` 与源目录一致；`node scripts/arch-check.mjs` 0 违规；`npx tsc --noEmit` 通过；`node scripts/fix-specifiers.mjs --check` 0 差异。

### W1 web 服务 TS 静态剥离（前置小改，先于 core 改名）
- 改 `src/web-server.js`：`serveStatic` 中 `.js` 请求找不到文件时回落同名 `.ts`；读到的 `.ts` 经 `stripTypeScriptTypes(code, { mode: 'strip' })` 输出（`content-type: text/javascript`，etag 按源文件 mtime/size）；MIME 增 `.ts`；`staticStamp` 改为扫描目录内实际文件（或同时含 `.js/.ts`）；`serveIndex` 的 stamp 正则同时匹配 `.js`/`.ts`。处理 `ExperimentalWarning`（见 §10-4）。
- **退出判据**：未迁移 web + 已改名 core 冒烟（例如先只改 `core/sse.ts`）可被浏览器加载；web 静态/路由相关 verify 用例通过。

### W2 core 内核（130 文件 / 18,493 行；探针 447 errors）
- 顺序（被依赖优先、叶→根）：`core/text` → `core/highlight` → `core/session` → `core/providers` → `core/tui` → `core/mermaid` → 根级纯函数（ledger、compact、protocol、permissions、thinking、model-registry、i18n、guard、diff、progress、sandbox、shadow、sse、api-url、chunks、budget、breaker、client…）→ `core/insights` → `core/assistant`。
- 每子批：rename + `node scripts/fix-specifiers.mjs` + 补类字段声明/修类型 → tsc 0 → 相关 `test/verify.js --grep` → `npm run arch`。
- 注意：被 web 引用的 8 个模块（sse、protocol、commands、i18n、model-registry、thinking、progress、ledger）在 W1 完成后即可改名；`core/` 不得引入 `node:*`、`process`。
- **退出判据**：`core/` 无 `.js`；core 相关 verify 全过；arch 0；tsc 0。

### W3 src 适配层（168 文件 / 34,072 行；探针 2,652 errors）
- 顺序：叶子适配（api-url、fs-atomic、bash-output、git-args、http-utils、history、clipboard…）→ 中间层（tools、permissions、config、session、session-wal、skills、extensions、hooks、plugin-*、cron*、voice*、web-routes/*、web-server、mcp*、acp*、assistant-*）→ 入口与交互层（cli、commands、repl、tui、web）→ 最后 `src/agent.ts`（4,614 行，探针 1,082 errors；先批量补 `Agent` 类字段声明）。
- **退出判据**：`src/` 无 `.js`；`node test/verify.js` 全量结果与基线一致（除既有失败）；arch 0；tsc 0；`node bin/geini.ts --version/--help` smoke。

### W4 web 前端（45 文件 / 14,072 行；探针 106 errors）
- `web/*.js → .ts`；11 行 `/core/*.js → .ts`；`index.html` 的 `/app.js → /app.ts`；web-server 的 `staticStamp` / `serveIndex` / MIME 收尾。
- **退出判据**：`web/` 无 `.js`；tsc 0；启动 `geini web`（loopback）curl `/`、`/app.ts`、`/core/sse.ts` 断言 200、`text/javascript`、无类型注解残留；web 相关 verify 通过。

### W5 mcp + scripts + 入口/启动器（mcp 15/3,319；scripts 12/1,954；start 246；bin 6）
- `mcp/*.mjs → mcp/*.mts`；`src/mcp.js:296` 的发现逻辑改为接受 `.mjs` 与 `.mts`（用户项目仍可放 `.mjs`，本仓库内置改 `.mts`），`process.execPath` 直跑 `.mts` 已验证可行。
- `scripts/*.mjs → *.ts`：arch-check / dep-health / version / build-cli 等；`version.mjs` 8 处、`phase3-ab-worker` 10 处等按语义改；`build-cli.mjs:8` 入口改 `bin/geini.ts`。
- `bin/geini.js → bin/geini.ts`（保持无 shebang）；`start.js → start.ts`；`cli.js:1103`、`install.js:130,201`、根启动器（`geini`、`geini.cmd`、`geini-web.cmd`、`start.cmd`）与 package.json `bin/main/files` 同步。
- **退出判据**：全仓无 `.js/.mjs`（`skills/`、`test/fixtures/` 除外）；`npm run arch`、`npm run dep-health`（dependencies 空）、`npm run build:cli`（bun）通过；各 `.cmd`/sh 启动 smoke。

### W6 test 迁移与全量收口（test 27 文件 / 31,448 行；verify.js 28,474 行）
- `test/fixtures/*.mjs` 保持 `.mjs`；`test/harness.mjs → .ts`；`test/*.js → .ts`；`verify.js → verify.ts` 最后做：357 行路径字面量按映射表 codemod（`'src/x.js' → 'src/x.ts'` 等），92 处 `import.meta.url` 不变，`entry: bin/geini.js has no shebang` 用例改名/改路径但断言不变。
- 更新 `package.json` scripts.verify 链、`AGENTS.md`、`README.md`、`README.en.md`、`docs/` 的扩展名、目录约定、Node 版本与类型规则。
- **最终门禁**：`npm run verify` 全链 0 failed（除 W0 归档的既有失败）；`npm run arch` 0；dep-health 运行时依赖 0；`npm run build:cli` 冒烟；启动基准复测 vs W0（门槛见 §8）；`geini web` 浏览器 smoke；TUI smoke；`node test/long-task-p1.js`（会话恢复）、`node test/bench.mjs`（启动/Grep）按触发条件补跑。
- **完成定义**：全仓源码 `.ts/.mts`（`skills/`、fixtures 除外）；`npx tsc --noEmit` 0 error；verify 与基线一致或更好；arch 0；dep-health 0 运行时依赖；文档同步。

## 8. 启动性能门禁与备用路线

- W0 记录 `node bin/geini.js --version` 与 `node test/bench.mjs` 基线（探针：65ms）；W6 复测 `node bin/geini.ts --version`。
- **门槛**：`--version` 5 次均值增幅 ≤ 60ms 且 ≤ 2×（探针值 +58ms / ×1.89 在门槛边缘）。超过则在后续单独启用备用路线，不改本次源码布局：
  - `tsconfig.build.json`：`extends ./tsconfig.json`，`noEmit:false`，`outDir:"dist"`，`rootDir:"."`，`rewriteRelativeImportExtensions:true`（TS 7.1.2 实测 `import './a.ts'` → emit 为 `'./a.js'`）；
  - `scripts/build.mjs`：`tsc -p tsconfig.build.json` + 复制 `web/` 静态资源（html/css/svg/webmanifest）、`package.json`、`vendor/`（如需要）；
  - 启动器优先 `dist/bin/geini.js`，不存在时回落 `bin/geini.ts`。
- 单文件发行路径不受影响：bun 直接打包 `.ts` 入口。

## 9. 主要风险与缓解

| 风险 | 证据 | 缓解 |
|---|---|---|
| 类字段缺失占 4040/5100 错误 | TS2339 4040，去重 1369 个 `file×type×prop`，`src/agent.ts` 1026、`test/verify.ts` 984 | 写一个从 `this.x = ...` 收集字段名的草稿脚本生成 `x;` 声明，人工复核类型；按文件归并 |
| `verify.js` 单文件 28k 行、357 处路径字面量 | 见 §3.2 | W6 映射表 codemod，不手改断言；迁移期间它保持 `.js` 不动 |
| 实验 API 的 ExperimentalWarning | 实测 stderr 一行 | W1 观测是否影响现有测试/输出；可 `process.emitWarning` 包装过滤或 launcher `--disable-warning=ExperimentalWarning`；再不行退回预编译 core 子集 |
| 启动 +58ms | 65 → 123ms | §8 门禁；`NODE_COMPILE_CACHE` 实测无效已排除 |
| Node 版本下限被抬高 | engines `>=22.0.0` → `>=22.18.0` | launcher 检测 minor；22.6–22.17 补 `--experimental-strip-types`；Termux 版本待确认（§10-3） |
| 既有未提交修改与既有 verify 失败 | 79 项未提交；1 个既有失败 | W0 快照提交并归档基线差，不混入迁移 commit |
| TS 7 是新 major（Go 编译器） | 7.1.2 实测选项均可用 | 只用标准选项；异常时回退 `typescript@5.x（≥5.7，同选项集）` |

## 10. 开放决定（需你确认）

1. **类型严格度的终点**：本轮完成定义是 `strict:false` 0 error（主线），还是把 S2（`noImplicitAny`，约 7,000+ 处隐式 any）/ S3（全量 `strict`，14,865 errors）也纳入？建议主线完成后再单独立项、用递减棘轮推进。
2. **`web/` 是否同步 TS 化**：计划默认是（W4）；若想缩小首轮范围可暂留 JS，W1 的回落逻辑同时兼容两种状态。
3. **Termux 设备 Node 版本**：`node -v` 与 `node -p "process.features.typescript"` 需在手机上确认；决定手机端直跑 `.ts`、加 `--experimental-strip-types` 还是用预构建产物。
4. **`stripTypeScriptTypes` 的 ExperimentalWarning** 是否接受（`geini web` 启动时 stderr 多一行）；不接受则走过滤或预编译 core 子集。
5. **`test/fixtures/*.mjs` 保持 `.mjs`**（建议，少动 MCP 发现兼容）还是也改 `.mts`。


## 12. 执行结果（2026-12-25）

- **提交**：`b398a6d` 基线 → `c392341` W0 → `40e4dc5` W1 → `26072c7` W2 → `8de35fc` W3 → `ebcf240` W4 → `dd5667b` W5 → `00c3357` W6 → 文档收口（本提交）。
- **源码形态**：`bin/`、`src/`、`core/`、`web/`、`scripts/`、`test/` 全部 `.ts`，`mcp/` 全部 `.mts`；仅保留 `skills/skill-creator/scripts/lint-skill.js` 与 16 个 `test/fixtures/*.mjs`（计划 §2/§10 例外）。
- **类型门禁**：`npx tsc -p tsconfig.json --noEmit` → **0 error**（`strict:false`）。`strict:true` 仍留作后续严格度专项（§10-1）。
- **结构守卫**：`node scripts/arch-check.ts` → 0 违规、0 环（360 文件 / 902 条本地依赖边 / 32 个超限预算；`AGENTS.md` 超限清单已同步为实际 29 个文件，19 处文档漂移清零）。
- **说明符与依赖**：`node scripts/fix-specifiers.ts --check` → ok；`node scripts/dep-health.ts --out docs/dependency-health.md` → 运行时依赖 0，报告已刷新。
- **测试结果**：
  - `node test/verify.ts`：**810 passed / 0 failed**（W0 基线为 809/1，既有失败已随迁移前工作树修复）；
  - `context-overflow.ts` 4/0、`assistant-routing.ts` 11/0、`round-continuation.ts` 13/0、`long-task-p1.ts` 13/0、`shell-compat.ts` 5/0、`model-provider-keys.ts` 4/0；
  - `long-task-p0.ts` 3 passed / 1 failed：`resume enforces a read-only restatement phase before execution` 在迁移前 `D:\AI\geini-work` 原仓库同样复现（原 `src/agent.js:3997` / 迁移后 `src/agent.ts:4106` 读取 undefined 响应），属既有基线失败，未混入本次迁移。
- **启动耗时**：`node bin/geini.ts --version` 5 次均值 **111ms**（118.1 / 109.7 / 107.8 / 110.4 / 109.3ms；探针 123ms，门槛 ≤60ms 且 ≤2×，满足，备用预编译路线未启用；W0 基线 65ms）。
- **发布与启动 smoke**：`node scripts/build-cli.ts` 成功（291 模块 → `dist/geini.exe`）；`geini.cmd` / `start.cmd` / `node start.ts --version` / `node bin/geini.ts --version` 均 exit 0。
- **兼容修复要点**：`src/ts-strip.ts` 封装 Node `stripTypeScriptTypes` 并在 Bun 运行时回退 `Bun.Transpiler`，修复 `bun build --compile` 单文件 exe 找不到 `node:module` 导出的问题；浏览器侧 `web/*.ts` 与 `core/*.ts` 由 `src/web-server.ts` 即时剥离，零构建。
- **文档同步**：`AGENTS.md`、`README.md`、`README.en.md`、`docs/decisions/`、`docs/features/`、`docs/architecture-review-2026-12-23.md`、`docs/phase3-ab.md`、`docs/SOP.md` 的项目路径、Node ≥ 22.18、类型规则与测试命令已更新；`docs/dependency-health.md` 已重新生成。
- **开放决定落地**：`web/` 同步 TS（完成）；`ExperimentalWarning` 已由 `src/ts-strip.ts` 内部拦截；`test/fixtures/*.mjs` 按计划保持 `.mjs`；严格度终点保持 `strict:false` 0 error；Termux 设备侧 Node 版本仍待在手机上确认（§10-3）。

## 11. 证据索引

- 规模/错误：本计划 §3 的探针数据（临时副本 + TS 7.1.2 实测，2026-12-25）。
- 源码点位：`src/web-server.js:74-75,271-282,295-296,314-315`、`web/index.html:1029`、`src/mcp.js:296,309`、`src/cli.js:1100-1103`、`src/install.js:130,201`、`src/shell-command.js:7`、`src/version.js:21`、`src/ripgrep.js:45-46`。
- 守卫/工具：`scripts/arch-check.mjs:9-10,17-48,124`、`scripts/dep-health.mjs:6-8`、`scripts/build-cli.mjs:8`、`test/verify.js:12740-12744`、`package.json:24-25`。
- 约束文档：`AGENTS.md`（硬约束表、目录约定、验证要求）。