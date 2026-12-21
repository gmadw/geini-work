# 0014 版本号管理：`package.json` 单一事实来源 + SemVer 递增脚本

- 状态：已采纳
- 日期：2026-12-21

## 背景

项目此前只在 `package.json` 里有一个 `version: "0.1.0"`：没有 `--version`，TUI 自己读 `package.json`，8 个内置 MCP 服务器各自硬编码 `'0.1.0'`，也没有 `CHANGELOG.md` 与 git 标签约定。结果是版本号既看不到、也容易在多处漂移，发布时没有可执行的一步流程。

## 决策

- **`package.json` 的 `version` 是唯一事实来源**，遵循 SemVer。`core/version.js` 放平台无关的解析、比较、递增（`bumpVersion`）与 CHANGELOG 文本维护；`src/version.js` 负责读 `package.json`、一致性检查、递增并写文件、打附注标签。
- **各入口只派生不复制**：`geini --version` / `geini version`、TUI 欢迎卡片、Web `/api/state` 与 `/api/version`、内置 MCP 的 `serverInfo.version` 都读取 `src/version.js`；单文件构建在编译期用 `--define process.env.GEINI_BUILD_VERSION` 注入同一份版本作为兜底。
- **发布流程**：`geini version bump <release>`（简写 `geini version <release>`、`geini version --set x.y.z`）或 `node scripts/version.mjs <release>` 同时更新 `package.json` 与 `CHANGELOG.md`（把 `[Unreleased]` 段落搬到新版本下，或用 `--notes` 指定摘要）；`--dry-run` 只计算；`--tag` 先预检工作树干净，再写文件、提交并打 `v<version>` 附注标签。工作树不干净时在写文件前就报错，不留下"版本号改了但没打上标签"的半成品。
- **一致性可校验**：`geini version check` / `npm run version:check` 校验 `package.json` 合法且 `CHANGELOG.md` 最新条目与它一致，`test/verify.js` 也将其纳入回归。
- 不支持降级（`--set` 目标必须高于当前版本），已存在的 CHANGELOG 条目拒绝重复写入。

## 备选方案

- **在源码里维护一个 `VERSION` 常量**：打包简单，但等于第二份事实来源，`package.json` 与常量迟早漂移；改为运行时读 `package.json`，构建产物用编译期注入兜底。
- **引入 `standard-version` / `release-it` 等第三方工具**：功能齐，但项目硬约束是零运行时依赖，且发布脚本本身只有几十行纯逻辑，用 Node 内置模块即可覆盖。
- **单独的 `VERSION` 文件**：多一份需要同步的文件，没有额外收益；`package.json` 本身已是分发清单的一部分。
- **自动从提交历史生成 CHANGELOG**：需要解析 git 历史并约定 commit 规范，对当前单人/小团队仓库过重；保留手工摘要 + 自动搬移 `[Unreleased]` 的轻量模式。

## 后果

- 改版本号只需跑一条命令：`package.json`、`CHANGELOG.md` 一起更新，可选提交与打标签；其他位置自动跟随。
- 预发布版本（如 `1.2.3-beta.1`）按 SemVer 优先级比较和递增；`patch/minor/major` 对预发布版本会按 npm 语义收口到正式版本。
- 版本检查只覆盖 `package.json` 与 `CHANGELOG.md`；`docs/dependency-health.md` 里的版本号是生成物快照，发布后需要手动重跑生成命令刷新。
- 单文件可执行产物在非源码目录运行时依赖编译期注入；直接改二进制内的版本号不会生效，必须重新构建。

## 验证

- `node test/verify.js`：`version: semver ...`、`version: changelog ...`、`version: app version ...`、`version: cli ...`、`version: script ...`、`version: built-in mcp ...`、`version: web ...` 用例。
- `node scripts/version.mjs --check` 退出码为 0。
- `node bin/geini.js --version` 输出 `geini work <package.json version>`。