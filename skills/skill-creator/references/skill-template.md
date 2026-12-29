# Skill Template — geini 的 SKILL.md 骨架

> 这是一个用于参考的填空模板，不是一份"应当死板套用"的格式。先理解每个章节存在的理由，然后再决定本次 skill 是否需要它。

## Frontmatter

```yaml
---
name: <kebab-case-name>     # 必填，与目录同名（小写字母开头，仅小写字母/数字/连字符）
description: |              # 必填，触发面，是 LLM 决定要不要打开 skill 的依据
  一句话能力 + 具体触发场景 + 不该触发的相邻情况
---
```

`description` 见 `description-rubric.md`。不要写 `allowed-tools`、`license`、`model` 这几个 frontmatter 键（geini 不识别，lint 会拒绝）。

## 正文章节（推荐顺序）

原则：`description` 负责触发；正文负责执行。不要把同一批触发条件在 body 里再写一遍。

```markdown
# <Skill Name>

## Inputs to collect
- 调用 skill 之前 LLM 要先问用户/读上下文确认的信息（提问用 AskUserQuestion）
- 没有这一节，模型会用错误假设硬上

## Procedure
- 步骤动作（祈使句）
- 每个步骤说"这样做的原因"，不是只给命令
- 少写空泛的 ALWAYS / NEVER；写"为什么这么做"和"不这么做的后果"
- 引用技能自带文件时写：先用 Skill 工具拿到返回里的 Base directory，再用 Read 读取 <Base directory>/references/<file>.md

## Output contract
- 这个 skill 应该输出什么形式
- 文件、消息、还是结构化数据

## Failure handling
- 失败应该怎么办：放弃、降级、回报用户
- 容易卡的地方提前打预防针（如权限被拒、依赖命令不存在、Windows shell 差异）

## Examples
- 真实例子（input → output），不是虚构的 placeholder
- 1-2 个就够，不要写 5 个
```

可选章节：`Inputs to collect`。如果 skill 输入非常直接，可以省略。

可选章节：`## Windows (win32) platform notes`。如果 skill 包含 shell 命令或脚本调用，加一个 Windows 适配段落，说明在 geini 的 `Bash` 里该用什么（`Bash` 在 Windows 自动选 Git Bash 或 cmd.exe，可用 `shell` 参数指定 `git-bash` / `cmd`，PowerShell 命令需显式 `powershell -NoProfile -Command "..."` 配 `shell: "cmd"`，或优先用 Read/Write/Edit 工具替代 shell 文件操作）。纯流程 skill（无 shell 命令）可跳过。

不推荐章节：`When to use this skill`。触发条件应放进 frontmatter `description`，避免重复占用 context。

## 模板示例：填空版

下面是一个虚构的 `db-migrator` skill 用本模板填出来的样子：

```markdown
---
name: db-migrator
description: |
  Generate and apply Postgres schema migrations. Use when the user asks to
  "add a column", "migrate the database", "alter a table" or describes a
  schema change. Do NOT use for one-off SQL queries (use direct psql instead).
---

# DB Migrator

## Inputs to collect
- 目标表名（用户没说就用 AskUserQuestion 问）
- 变更类型与具体字段
- 是否需要在生产环境跑（影响是否要包在事务里）

## Procedure
1. 用 Glob 查看 `migrations/` 目录确认下一个序号
   原因：避免序号冲突，且不用 Bash 起 ls 省一次权限确认
2. 用 Write 生成 up/down SQL 文件到 `migrations/`
   原因：down migration 是回滚保险
3. 本地有测试 Postgres 时先用 Bash 在测试库 dry run
   原因：catch 语法错误，不污染真实数据库；测试库连接串由用户提供

## Output contract
- 一个文件 `migrations/NNNN_<description>.sql`
- 包含 `-- up` 和 `-- down` 两段

## Failure handling
- dry run 失败 → 报错给用户，不要尝试自动修复 SQL
- 序号冲突 → 跳号，不要覆盖

## Examples
Input: "给 users 表加一个 last_login_at timestamp"
Output: 创建 `migrations/0042_add_users_last_login_at.sql`
```

## 写作约束清单

- 正文 ≤ 500 行；超出就拆 `references/<topic>.md` 然后用 `详见 references/...` 引用（并在正文告诉模型通过 `Base directory` 拼出完整路径用 `Read` 读取）
- 正文优先写执行动作、输出约束、失败处理；不要写 README 式背景介绍、功能导览、模块化 API 教程
- 触发条件和 near misses 放 frontmatter `description`，不要在正文重复列一遍
- 示例保留 1-2 个 canonical case；其余让模型通过脚本 `--help`、引用文件或代码自查
- 假设读者是另一个 geini 会话的模型，不假设它已知项目背景；只引用 geini 真实存在的工具（`Read`/`Write`/`Edit`/`Glob`/`Grep`/`Bash`/`Skill`/`Extensions`/`AskUserQuestion`/`Task`/`TaskManage`/`Wait`/`Memory`）
