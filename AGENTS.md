# AGENTS.md

## 谁该读这份文件

**读者**：任何在本仓库工作的编码智能体——包括 geini 自己（`src/system-prompt.js` 的 `PROJECT_FILES = ['AGENTS.md', 'GEINI.md']` 会把本文件注入为 `# Project instructions`），以及其他按同名约定读取项目说明的宿主。

**维护权**：本文件由人维护。geini work 的系统提示明确要求智能体"不要改 AGENTS.md"（`src/system-prompt.js`），所以智能体只读不写；发现约定与代码不一致时，在答复里指出并给出建议，由人决定是否改。

**事实来源优先级**：本文件 > `README.md`（用法与能力说明）> `docs/`（记录与报告）。`docs/` 里与本文件冲突的内容以本文件为准；`docs/SOP.md` 是外部模板，**不适用于本仓库**（见该文件顶部说明）。

## 项目定位

`geini work` 是一个零依赖的终端 coding agent：Node ≥ 22、纯 ESM、无任何 npm 运行时依赖。

## 硬约束（可机器校验，违反即视为未完成）

| 约束 | 校验方式 |
|---|---|
| 不引入运行时依赖：`package.json` 的 `dependencies` 必须为空，只能用 `node:` 内置模块 | `node scripts/dep-health.mjs` 报告"运行时依赖"与"Node 内置模块"清单 |
| `core/**/*.js` 平台无关：不得 import `node:*`、不得出现 `process`、不得 `require(` | `test/verify.js` 用例 `core: platform-neutral modules never import node built-ins` |
| ESM only：只用 `import` / `export` | `package.json` 的 `"type": "module"`；`test/verify.js` 对 `mcp/*.mjs` 断言无 `require(` |
| `src/*` 兼容 shim 必须逐个导出与 `core/` 完全相同的实现，不得各写一份 | `test/verify.js` 用例 `core: src shims re-export the exact same implementations` |
| `bin/geini.js` 首行不能是 `#!` | `test/verify.js` 用例 `entry: bin/geini.js has no shebang` |
| 默认只监听 `127.0.0.1`；监听非 loopback 地址必须同时给 token | `src/web-server.js` 启动前校验，缺 token 直接抛错 |
| 无人值守宿主默认不得使用 `acceptEdits` / `bypassPermissions`，除非按场景显式 opt-in。**哪些宿主算无人值守，以"安全底线"的宿主清单为唯一事实来源**；清单外的新宿主必须显式表态 | `test/verify.js` 用例 `permissions: unattended hosts refuse elevated modes`、`permissions: unattended grant is explicit, per-mode and never implicit`、`permissions: every Agent host gates elevated modes or is explicitly exempt`、`permissions: grant travels host → agent → subagent`、`permissions: cron grant is per job, not per daemon`、`permissions: Task subagent inherits the parent grant but never widens it`、`permissions: acp never accepts an unattended grant`、`acp: server refuses to start with an elevated mode`、`cli: non-interactive -p refuses elevated modes from flag and config`、`cli: --allow-unattended opts in per invocation and announces itself` |
| 新增能力必须补 `test/verify.js` 用例 | 由评审与 `node test/verify.js` 的 0 failed 共同保证 |

可选加速产物是**允许的例外**：多平台 ripgrep 二进制（`vendor/rg/`）与 `dist/` 里的原生单文件（`scripts/build-cli.mjs` 用 bun 编译）属于构建物，不写进 `dependencies`；缺失时 CLI / Web 必须回退到纯 JS 实现。

## 约定（需要判断，不做机器校验）

- **文件规模**：新增文件控制在 350 行以内，200 行左右为宜。既有超限文件（`src/web-server.js` 1835、`src/agent.js` 1038、`src/repl.js` 813、`src/cli.js` 779、`src/tui.js` 659、`src/mcp.js` 643、`src/tools.js` 514、`src/acp.js` 409、`src/extensions.js` 404、`src/acp-stdio.js` 367、`core/ledger-render.js` 351）**只在任务本身涉及该文件时**顺手拆分，不为拆而拆，也不把拆分混进无关任务。
- 空 `catch` 必须写注释说明为什么可以忽略。
- 错误信息面向使用者，写清"发生了什么 + 怎么改"。
- 公共函数尽量可测试：把纯逻辑与 IO 分开。
- 注释解释"为什么"，不复述"是什么"。

## 目录约定

```
bin/geini.js          入口（首行无 shebang）
core/*.js             平台无关内核（宽度 / 渲染 / 会话 / 压缩 / provider / 协议 / 账本 / 权限 / 守卫 / 差异 / 进度 /
                      分块 / 消化 reduce）
core/tui/*.js         平台无关 TUI（document / frame / rows / keys / select / suggest / table / palette / wordmark …）
core/providers/*.js   三协议适配：anthropic（Messages）/ openai（Chat Completions）/ responses
core/session/*.js     会话事件与修复
core/text/*.js        宽度计算
core/highlight/*.js   语法高亮
core/insights/*.js    数据飞轮内核（度量 / 签名 / 蒸馏 / 记忆排序 / 候选队列 / 渲染）
core/assistant/*.js   助理（Router）内核（路由表 / 派发计划 / 任务上下文 / 时间线 / 闭环 / 版本回退）
src/*.js              Node 适配层，一个模块一个主题（agent / tools / mcp / acp / web-server / cron / digest / plugins …）
src/tui-*.js 等       兼容 shim，实现一律来自 core/（另有 transcript / compact / commands / api-url / sse /
                      model-probe / openai / responses）
mcp/*.mjs             项目级内置 MCP 服务器（零依赖、只读；`_` 前缀文件与子目录是共享库，不被发现）
mcp/mcp.json          可选清单：覆盖 / 禁用（"disabled": true）/ 新增内置服务器
web/                  浏览器 UI 与 PWA manifest（只依赖 `/core/*` 与 `/api/*`）
skills/               项目级技能（受版本控制）。geini work 会把 `<cwd>/skills` 作为第一优先级技能目录加载，
                      改动会直接影响本仓库会话里可用的技能
test/verify.js        测试主入口（全部用例）
test/bench.mjs        性能基准
test/workload.mjs     TUI / 工具工作负载
test/fixtures/        本地 fixture（SSE、OpenAI、Responses、MCP HTTP）
scripts/              build-cli（单文件编译）、dep-health、insights-report
docs/                 依赖体检、洞察报告、性能记录、安卓路线、决策记录（decisions/）、特性规格（features/）、
                      讨论（discussions/）、预览图（preview/）
examples/             接入示例片段（Python MCP 服务器、ACP runner 配置）
vendor/rg/            多平台 ripgrep 二进制
BACKLOG.md            特性看板；细节在 docs/features/Fxxx-*.md
根启动器              geini（POSIX）、geini.cmd / geini-web.cmd / start.cmd（Windows）、start.js
```

### 不要当成项目代码的目录

以下目录是运行时状态或其他智能体/宿主的工作区数据，**不属于本项目源码**，不要读改、不要为它们补测试或文档：

- 已被 `.gitignore` 忽略：`.geini/`、`.worktrees/`、`.tmp/`、`.impeccable/`、`agents/`、`coding_memory/`、`context/`、`memory/`、`messages/`、`todo/`
- 未纳入版本控制的宿主产物：`.screenshots/`、`.tmp-live/`、`.trae/`、`.workbuddy/`

## 提示层、扩展与记忆

- **项目约定**：`AGENTS.md` 优先，其次 `GEINI.md`，取第一个存在的注入为 `# Project instructions`。
- **用户档案**：`~/.geini/USER.md`，跨工作区共享；工作区里的 `USER.md` 不读取。
- **长期记忆**：`~/.geini/projects/<workspace>-<hash>/memory.md` 是热层（进提示）；压缩时被挤出的过期/超上限条目移入同目录的 `memory.cold.md`（不进提示，仍可被 `Memory` 的 `recall` 检索）。被上下文压缩驱逐的消息原文保留在会话文件的 `compaction` 事件里，`Recall` 工具按关键词回取。会话记录在同目录的 `sessions/*.jsonl`。**仓库根的 `memory/` 与此无关。**
- **MCP 三层**，优先级从低到高：`<cwd>/mcp/*.mjs`（项目内置）< `~/.geini/plugins/*/plugin.json` < `~/.geini/mcp.json`。后层同名条目覆盖前层；写 `null` 或 `{ "disabled": true }` 是墓碑，会屏蔽前层的同名服务器。内置服务器同样**默认关闭**，发现阶段只读目录名，不 spawn 进程。
- **技能目录优先级**：`<cwd>/skills` > `~/.geini/skills` > `~/.agents/skills`（可用 `GEINI_AGENTS_HOME` 改）> 插件附加目录。
- **钩子事件**：`SessionStart` / `UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Stop`。`SessionStart` 与 `UserPromptSubmit` 可通过 `hookSpecificOutput.enableMcp` / `enableSkills` 按名字开启扩展。

## 验证要求

**每次改动必跑**：

```bash
node test/verify.js     # 全部用例，必须 0 failed
```

**按触发条件补跑**：

```bash
node test/bench.mjs                                           # 改到 Grep、启动路径或热循环
node test/workload.mjs                                        # 改到 core/tui、工具执行或进度渲染
node scripts/dep-health.mjs --out docs/dependency-health.md   # 新增/移动模块或改依赖
node scripts/insights-report.mjs --out docs/insights.md       # 改了账本字段、度量或经验规则
```

不允许宣称"完成"而没有测试输出。修 bug 先复现、再定位根因、最后修。

## 安全底线

- 默认只监听 `127.0.0.1`；对外暴露需显式指定 host 与 token。
- **宿主清单（唯一事实来源）**：谁算"有人在旁边"只认这张表。新增宿主必须在这里落一行，并在 `test/verify.js` 里过闸门或进带理由的豁免名单。

  | 宿主 | 有人值守？ | 闸门与提问通道 |
  |---|---|---|
  | `geini`（REPL / TUI，stdin 与 stdout 都是 TTY） | 是 | 不拦 |
  | `geini`（REPL，stdin 或 stdout 不是 TTY：管道 / CI / systemd） | **否** | 入口 `assertModeForHost()`；提问通道恒为拒绝 |
  | `geini -p` / `--resume` | 否 | 入口闸门，授权来自本次 `--allow-unattended` |
  | `geini assistant -p` | 否 | 同上 |
  | `geini digest` | 取决于 TTY（同 REPL 规则） | 入口闸门，授权来自本次 `--allow-unattended`；提问通道恒为拒绝（分块子代理只有只读工具）；`--manifest` 路径不建 Agent，不需要授权 |
  | `geini cron` | 否 | 每个 job 的 `unattendedApproval` |
  | Task 子代理 / Route 执行 Agent | 继承父会话 | 只能继承父授权，不得扩大 |
  | `geini acp`（HTTP）与 `geini acp stdio` | 否 | **不提供授权**：高权限模式直接拒绝；stdio 侧 `session/new` 传入的 `modeId` 同样过闸 |
  | `geini web`（loopback） | 是 | 浏览器即操作者 |
  | `geini web`（非 loopback + token） | **否** | 启动闸门 + `/api/mode` 切换时再过一次；token 持有者不等于操作者 |
  | `web-commands`（只跑斜杠命令） | — | 豁免：不经过工具授权，没有可放行的写操作 |

- `permissionMode` 为 `acceptEdits` 或 `bypassPermissions` 时会在**提问之前**直接放行，因此无人值守宿主默认拒绝这两种模式：`core/permissions.js` 的 `assertModeForHost()` 在入口抛错。**判定"有人在旁边"与"提问通道能不能用"必须用同一个谓词**（`src/host-tty.js` 的 `isInteractiveHost()`：stdin 与 stdout 都是 TTY）——否则会出现"闸门判无人值守、提问却阻塞等 stdin 并把提示写进管道"的矛盾。
- 无人值守 + `default` / `plan` 不是"半自动"：提问通道恒为拒绝，所以 `default` 下写操作必被拒、`plan` 下只有只读工具能过。想让无人值守任务真的写文件，只能显式授权。授权也要选对模式：`acceptEdits` 只放行 Write / Edit，无人值守下 `Bash`、`Task` 等仍会被拒；要跑命令或派子代理得授 `bypassPermissions`。
- **授权必须沿 宿主 → Agent → 子代理 逐层传递**：宿主把授权交给 `assertModeForHost()` 之后，还必须作为 `unattendedGrant` 传给 `new Agent(...)`，Task 子代理与 Route 执行 Agent 再从父 Agent 继承。漏传一层的后果是账本记成"未授权"，而且被授权的运行反而派不了子代理（子代理拿空授权过不了闸）。
- **无人值守自动批准必须显式 opt-in，且粒度跟着场景走**（`parseUnattendedGrant` / `allowsUnattendedMode`）：

  | 场景 | 授权方式 | 为什么不共用一个开关 |
  |---|---|---|
  | `-p` / `--resume` / `assistant -p` | 本次命令行 `--allow-unattended <mode>` | 一次性，用完即失效，不会污染其他调用 |
  | `geini digest` | 本次命令行 `--allow-unattended <mode>` | 与 `-p` 同理：一次性，用完即失效；分块子代理只有只读工具，通常用不着高权限 |
  | cron | 每个 job 的 `unattendedApproval`（`geini cron add --allow-unattended`） | daemon 会跑很多任务，全局开关等于把所有任务一起放行 |
  | Task 子代理 / Route 执行 Agent | 只能继承父会话的授权 | 子代理不该比父会话权限更大 |
  | `geini acp`（HTTP 与 stdio） | **不提供**，传了直接报错 | 远程执行面：授权它等于把任意命令执行交给 token 持有者 |
  | `geini web`（非 loopback） | **不提供** | 同上：浏览器在远端时，操作者与 token 持有者不是一回事 |

  授权只认点名模式：`bypassPermissions` 覆盖 `acceptEdits`，反向不成立；笔误（如 `bypass`）当场报错，不会静默当成"未授权"。**授权不读 `config.json`、不读环境变量**——配置里的 `permissionMode` 是全局的，写一次会让所有无人值守宿主一起变成全自动（cron 的 job 级授权存在 `~/.geini/cron.json`，那是授权的载体，不是全局配置）。
- **授权生效时必须留痕**：stderr 打印 `[unattended] …`；账本 `turn_start` 记 `unattended` 与 `unattendedGrant`。子代理与 Route 执行 Agent 没有自己的会话（`session: null`），所以它们必须在**父会话**账本里留下 `subagent_start` / `subagent_end`（含任务标识、mode、`unattended`、`unattendedGrant`）——否则"授权在子代理里生效"事后查不出来。
- 新增无人值守宿主时必须给 `Agent` 传 `unattended: true`、调 `assertModeForHost()`、把授权传下去；漏传 `interactive` 一律按无人值守处理。`test/verify.js` 的 `permissions: every Agent host gates elevated modes or is explicitly exempt` 会枚举 `src/` 里所有 `new Agent(` 的宿主逐个校验——按宿主校验，不是按 `ask: async () => 'n'` 的写法校验。
- `assertModeForHost()` 的 `grantHint` 要覆盖新宿主：给出与该宿主匹配的授权方式，别让 cron / web 场景收到"加 `--allow-unattended`"这种错指引。
- 不把密钥、token、Cookie 写入日志、会话记录或记忆文件。
