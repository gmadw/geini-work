# Anti-Patterns — geini skill 常见反例

> 每条都标注"为什么是反模式 + 该怎么改"，按 geini 真实的工具表、目录优先级和权限规则写。

## 1. 默认建 `.env` / `.env.example` / `.gitignore`

**反例**：不管三七二十一先给新 skill 铺一套 `.env.example` 和 `.gitignore`。

**为什么是反模式**：
- 大多数 skill 不需要外部凭证
- 凭空建 `.env` 给用户错觉"必须配置"
- `.gitignore` 是仓库级关心，不该放进 skill 包

**怎么改**：只有 skill 实际需要 API key 等外部凭证时才建，并在写之前用 `AskUserQuestion` 确认需要哪些配置。

## 2. 把 README.md / CHANGELOG.md / INSTALLATION.md 塞进 skill 目录

**反例**：同目录放 5 个 `.md` 文档文件。

**为什么是反模式**：
- skill 目录是给 LLM 读的，不是给人看的产品文档
- README/CHANGELOG 面向人类，模型不知道该不该读，浪费 token
- `lint-skill.js` 直接把 `README.md`、`CHANGELOG.md`、`INSTALLATION.md` 等列为禁用文件，会报错（exit 1）

**怎么改**：skill 包里只放 LLM 执行需要的文件（`SKILL.md`、必要的 `references/*.md` 与 `scripts/*`）。触发条件写进 `description`，执行说明写在 `SKILL.md` 正文。

## 3. 用 ALWAYS / NEVER / MUST 把模型限死

**反例**：
```markdown
## Procedure
1. ALWAYS read the entire codebase first
2. NEVER use any tool other than Read
3. MUST output JSON
```

**为什么是反模式**：
- 模型读了大量 ALWAYS/NEVER 后过拟合字面规则，丢失判断力
- 不解释 why，遇到边界情况只能僵硬执行或放弃
- "NEVER use any tool other than Read" 这类写法还会让模型不敢用 `Grep` 定位，白白烧 token

**怎么改**：写"为什么这么做"和"不这么做的后果"。例：
1. 先扫项目结构（避免凭空假设改错文件；可用 `Glob` 或 `RepoOutline`）
2. 定位符号优先 `Grep`，已知文件读全文用 `Read`
3. 下游要机器解析时输出 JSON 并说明 schema；纯叙述回答用 Markdown 并在结尾注明格式

## 4. description 只堆关键词

**反例**：
```yaml
description: PDF, text, extract, OCR, parse, document, file, read
```

**为什么是反模式**：
- 没说"什么时候用"，LLM 看了关键词命中就触发，不管语境；lint 也会因缺触发短语直接判失败
- 没说"什么时候不用"，和近义 skill 冲突触发

**怎么改**：见 `description-rubric.md`，必须含 What + When + Near misses。

## 5. 一个 skill 包里塞多 sub-skill / 多 sub-agent / hooks 全套目录

**反例**：目录里有 `agents/`、`sub-skills/`、`commands/`、`hooks/` 全套，以为 geini 会自动加载。

**为什么是反模式**：
- geini 技能发现只读取 `<skillDir>/SKILL.md`（frontmatter 的 `name`/`description` + 正文）以及正文引导模型去 `Read` 的 `references/`、用 `Bash` 跑的 `scripts/`
- `hooks/`、`agents/` 不会被技能机制当作扩展钩子或子代理自动装载
- 多 agent 编排属于主 Agent / 助理 Router（`Task` / `Route`），Worker 子代理本身拿不到 `Task`（`WORKER_EXCLUDED` 排除了编排工具），在 skill 里写"每个步骤派一个后台 Task"在 Worker 里会直接 `not_allowed`

**怎么改**：一个 skill 一个明确能力。需要并行子任务时写明由主 Agent 在同一轮发多个 `Task` 调用并汇总；需要助理多项目编排时在项目画像或助理提示里处理，不塞进普通 skill。

## 6. SKILL.md 超长（>500 行），全部塞主文件

**反例**：SKILL.md 写到 1000+ 行，包含大量元理论和背景史。

**为什么是反模式**：
- `lint-skill.js` 硬性限制正文 ≤ 500 行，超了直接失败
- 触发 skill 后正文全进 context，挤压对话空间

**怎么改**：`SKILL.md` ≤ 500 行（200 行左右为宜），详细材料拆 `references/<topic>.md`，并在 `SKILL.md` 写明相对引用（如 `references/rules.md`）。模型通过 `Skill` 返回值里的 `Base directory` 拼出 `<Base directory>/references/rules.md` 用 `Read` 按需读取——只写裸文件名模型不知道从哪读。

## 6.5 把 SKILL.md 写成 README / 教程 / API 文档

**反例**：主文件里充满 "How it works"、"Command line usage"、"As a Python module"，外加一长串示例。

**怎么改**：
- `description` 负责"什么时候触发 / 什么情况别触发"
- 正文只保留 procedure / output contract / failure handling / 极少量 canonical examples
- 需要细节时，让模型读 `references/` 或跑脚本 `--help`

## 7. 盲目引入重依赖脚本或第三方 npm 包

**反例**：自带 `requirements.txt` 或要求 `npm install` 一堆包，默认用户全局有 `python3`、`pip`、`jq`。

**为什么是反模式**：
- geini 本身是零运行时依赖的 Node ESM 智能体（Node ≥ 22.18），纯本地校验/格式化脚本用 Node 内置模块（`node:fs`、`node:path`）就能跨平台跑
- Windows 上 `python3` 常常不存在（通常是 `py` 或 `python`），shell 管道工具也可能没有

**怎么改**：自带脚本优先用纯 Node.js ESM（`.mjs` 或 `"type": "module"` 目录下的 `.js`）+ 内置模块编写，零安装依赖、跨平台；确需外部 CLI 或 Python 时，在 `SKILL.md` 写明前置检查（先探测命令是否存在）与 Windows 替代命令，并说明失败处理。

## 8. 照抄外部 harness 的技能契约

**反例**：从其他 agent 产品直接搬运 SKILL.md，里面引用该产品专有的工具名、后台任务轮询函数、模板变量或专有目录约定。

**为什么是反模式**：
- geini 的工具名与参数以 geini 实际注册表为准：`Skill`（不是小写调用语法）、`AskUserQuestion`（交互提问）、`Task`（参数 `description` + `prompt` + 可选 `role`，同轮多个同步调用并行执行并直接返回结果；后台参数是 `run_in_background`）、`TaskManage` / `Wait`（后台句柄管理/等待）、`Extensions`（技能与 MCP 开关列表）
- geini 系统提示的环境块是 `# Environment`（含 `Platform:`、`Shell:`），没有外部产品的上下文 XML 块，也不对 `SKILL.md` 做模板变量插值
- geini 项目技能目录是 `<repo>/skills/`，个人技能是 `~/.geini/skills/` 或 `~/.agents/skills/`

**怎么改**：迁移外部 skill 时先对照 geini 真实工具表逐条改写工具调用、参数名和路径，最后必须过 `lint-skill.js`（已内置外部契约词拦截）。

## 9. 默认依赖外部安装脚本 / install.sh

**反例**：`install.sh` 自动改用户的 `~/.bashrc` / `~/.zshrc`。

**为什么是反模式**：skill 是说明与资源包，不该有隐式改环境的副作用。geini 按目录自动发现 `SKILL.md`（启用由用户 `/skills on <name>` 或 `Extensions` 开启），不需要安装脚本。

**怎么改**：skill 包里不放 `install.sh`。如果确需前置工具，在 `SKILL.md` 步骤里写明如何检查、缺失时如何用清晰命令提示用户安装。

## 10. Shell 命令只写 bash 版本，不做 Windows 适配

**反例**：只写 `python3 scripts/xxx.py | grep "Page size"`，并假设 `Bash` 在 Windows 是 PowerShell。

**为什么是反模式**：
- Windows 上 `python3` 通常不存在，`grep`/`sed` 在非 Git Bash 环境不存在
- geini `Bash` 在 Windows 自动在 **Git Bash** 与 **cmd.exe** 之间选择，并非 PowerShell

**怎么改**：能交给 `Read`/`Write`/`Edit`/`Glob`/`Grep` 的文件操作不用 shell；必须跑命令时加 `## Windows (win32) platform notes`，给出 `shell: "cmd"` 下可用的命令或 `powershell -NoProfile -Command "..."` 显式调用，或直接用跨平台 `node "<Base directory>/scripts/xxx.mjs"`。
