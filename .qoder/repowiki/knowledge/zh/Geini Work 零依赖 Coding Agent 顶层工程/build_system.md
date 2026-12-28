## 1. 使用的构建系统与工具链

- **语言与编译**：TypeScript（`typescript@7.1.2`, `target: ES2023`, `module: NodeNext`），仅做类型检查，不产 JS。编译由 `tsc -p tsconfig.json --noEmit` 负责。参见 `tsconfig.json`。
- **运行时入口**：Node.js >= 22.18.0（见 `package.json` 的 `engines`），源码为 ESM（`"type": "module"`）。
- **可执行产物打包**：`scripts/build-cli.ts` 通过 `bun build --compile --target <os-arch>` 把 `bin/geini.ts` 编译成平台独立的可执行二进制，输出到 `dist/`，并同时注入 `process.env.GEINI_BUILD_VERSION`。
- **版本管理与发布脚本**：`scripts/version.ts` 提供 `--check` / `--set <x.y.z>` / `<patch|minor|major>` 等子命令，读写 `package.json`、更新 CHANGELOG 并可选打 git tag；其实现依赖 `src/version.ts` 和 `core/version.ts` 的公共函数。
- **质量门禁 (Gate)**：`scripts/gate.ts` 是本地与 CI 共用的串联器——它解析 `package.json.scripts` 中的 `verify` 链、再依次追加 `typecheck`、`specifiers:check`、`arch`、`memory:eval`、`long-task-quality`、`prompt-shadow` 等步骤，支持 `--only=`、`--skip=`、`--bail`、`--list`。其中 `typecheck` 会自行检测 `node_modules/typescript/bin/tsc` 是否存在，不存在时打印提示但继续运行其它步骤。

没有 Makefile / Dockerfile / 自定义 shell CI 文件，也没有独立的包管理器锁文件之外的发布流水线；整个构建即 `npm scripts` + `node scripts/*.ts`。

## 2. 关键文件

- `package.json` — npm scripts 中枢（`start`、`web`、`verify`、`gate`、`arch`、`typecheck`、`build:cli`、`version:bump`、`version:check`、`specifiers:check` 等），以及 `bin.geini`、`files` 发布清单。
- `tsconfig.json` — 全局 typecheck 配置，`include` 覆盖 `bin/**`、`core/**`、`src/**`、`web/**`、`mcp/**/*.mts`、`scripts/**`、`test/**`、`start.ts`。
- `scripts/build-cli.ts` — bun 单文件交叉编译逻辑（6 个目标：win/linux/darwin × x64/arm64），处理 host/target 探测、`BUN` 环境变量回退、并把 vendored `rg` 二进制复制到产物。
- `scripts/version.ts` — 版本递增/检查脚本。
- `scripts/gate.ts` — 质量门禁总调度。
- `scripts/arch-check.ts`、`scripts/dep-health.ts`、`scripts/specifiers:check` 对应 `npm run arch` / `dep-health` / `specifiers:check`。
- `bin/geini.ts`（经 bun 编译成 `geini.exe` 等）、`start.ts`、`geini.cmd`、`geini-web.cmd`、`start.cmd` 为 Windows 启动包装。

## 3. 架构与约定

### 三层构建模型
1. **类型层**：`tsc` 只校验，不产出任何文件（`noEmit: true`）。`npm run typecheck` / `typecheck:strict` 即为此层。Gate 会在类型检查前用 `access()` 判断 tsc 是否可用。
2. **源码/开发层**：所有源以 `.ts` / `.mts` 形式直接由 Node 或 Bun 解释执行，零额外构建依赖即可运行（README 中「零依赖」的定位在运行时层面成立）。
3. **分发层**：`npm run build:cli`（等价 `node scripts/build-cli.ts`）调用 `bun build --compile`，输出跨平台二进制。默认自动选择 host target，也可显式传 target key（如 `bun-windows-x64`）或传 `--all` 全量编译。

### target 命名约定
`TARGETS` 中的键形如 `bun-<os>-<arch>`（OS 取值 `windows` / `linux` / `darwin`，arch 取值 `x64` / `arm64`），输出文件名形如 `geini[-<platform>][-<arch>]`。Windows 下使用 `where.exe`、类 Unix 下使用 `which` 定位 `bun`；若失败会回退到 `%APPDATA%\npm\bun.cmd` 或 `/usr/local/bin/bun`。

### 版本号来源
`package.json.version` 是唯一事实来源（`scripts/build-cli.ts` 注释明确说明），同时在编译期以 `--define process.env.GEINI_BUILD_VERSION=<version>` 打入二进制作为兜底值。CI 通过 `npm run version:check` 校验 package.json 与 CHANGELOG 的一致性。

### Gate 步骤编排
- 把 `package.json.scripts.verify` 拆成独立步骤，便于 CI 日志定位哪条断言失败；
- `verify` 链内部用 `&&` 顺序连接了全部集成测试用例（replay、context-overflow、assistant-routing、round-continuation、long-task-p0/p1、shell-compat、model-provider-keys、web-security、redteam、skill-candidates）。
- Gate 对每个步骤接受 `(name, argv)` 元组，`argv` 为 `null` 表示该步骤需要前置依赖缺失时的“降级输出”。

## 4. 观察到的约定与约束

- **必须安装 Bun 才能打单机二进制**：`scripts/build-cli.ts` 在找不到 `bun` 时直接 `process.exit(1)` 并提示错误路径；Node 仍然是完整运行时入口（`node bin/geini.ts` / `node start.ts`）。
- **Cross-compile 需要联网**：同文件中提示「交叉编译需要联网下载目标平台运行时」。未匹配当前平台的 `--compile` 产物可能缺少对应的平台运行时。如果构建失败，需回到目标平台（或 CI）再次执行。
- **vendored ripgrep 必须随产物一起复制**：当 `spec.rg` 存在且 `vendor/rg/<file>` 存在时才会 `copyFileSync` 进 `dist/vendor/rg`；否则产物不带 rg 二进制。
- **typecheck 非 gate 的硬性阻断项**：`gate.ts` 在检测不到 `node_modules/typescript` 时只会记录 `missing` 字段并跳过该步骤，而不是报错退出；这是脚本刻意设计的降级行为。
- **入口模块一致性**：`bin/geini.ts` 被声明为 `bin.geini` 并发布到 npm（`package.json.bin` + `files` 包含 `bin`），因此对外发布时该文件必须存在并可被 Node 直接执行。
- **TSConfig include 必须维护**：新增目录时需同步加入 `tsconfig.json.include`，否则 `typecheck`/gate 的 typecheck 步骤不会覆盖新文件。
- **版本号变更必须配合 `scripts/version.ts --check`**：release 流程要求使用 `version.ts`（而非手动改数字）来写 CHANGELOG 并可选打标签 `v<version>`，以保障 package.json 与 CHANGELOG 一致。
- **脚本风格统一**：`scripts/*.ts` 顶部使用 `#!/usr/bin/env node` shebang + `import { fileURLToPath } from 'node:url'` 取得 root，与 `gate.ts`、`version.ts` 保持一致模式。