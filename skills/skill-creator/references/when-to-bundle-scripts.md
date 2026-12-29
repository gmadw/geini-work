# When to Bundle Scripts — 何时建脚本 vs 用其他机制

> 一个常见错误是"看到能写脚本就写脚本"。geini 已经有多种工具与机制处理不同类型的工作；先判断**这件事本质上是什么**，再决定用什么。

## 决策树

```
有一个动作要在 skill 里反复执行 →
│
├─ 这是确定性的本地计算（无需 LLM 判断）？
│   ├─ 是 → 写零依赖 Node.js 脚本（放 scripts/，用 Bash 以 node "<Base directory>/scripts/x.mjs" 运行）
│   └─ 否 → 继续往下
│
├─ geini 原生工具已经支持了吗？
│   ├─ 是 → 直接调用对应工具（Read / Write / Edit / Glob / Grep / Skill / Extensions / Bash / Memory 等），不写脚本
│   └─ 否 → 继续往下
│
├─ 涉及多子代理并行探索 / 对比评审？
│   ├─ 是 → 由主 Agent 在同一轮发多个同步 Task 调用（role 按只读/可写选 explore / worker），在 SKILL.md procedure 里写清分工
│   └─ 否 → 继续往下
│
├─ 涉及跨 session 信息传递？
│   ├─ 是 → 长期经验用 Memory 工具；临时产物写工作区内文件用 Write/Read（不要把临时进度塞进长期记忆）
│   └─ 否 → 继续往下
│
└─ 是判断性 / 创造性工作？
    └─ 让 LLM 在 SKILL.md 的 procedure 里直接做，不用脚本
```

## 各类工作对应的机制

### 用脚本（scripts/*.mjs）

适合：**纯本地确定性计算 / 校验 / 格式化**

例：
- `lint-skill.js` — 校验 SKILL.md frontmatter、结构、引用链接与工具契约
- 大文件解析、统计、格式转换

**判断标准**：跑同样输入永远得同样输出，不需要 LLM 介入。

**约束**：
- 用 Node.js（≥ 22.18）+ 内置 `node:*` 模块，不依赖第三方 npm 包，不要求联网安装。
- 脚本通过 `Bash` 调用 `node "<脚本绝对路径>" <参数>` 运行：路径从 `Skill` 返回的 `Base directory` 拼出，天然跨 cmd / Git Bash / sh。子代理在非交互模式下跑非只读 `Bash` 可能拿不到权限批准，因此默认让主 Agent 跑脚本，或先确认当前会话模式允许。
- 脚本内不要硬编码 `/tmp`：如需临时目录用 `node:os` 的 `tmpdir()` 或接收参数传入工作区内路径。

### 用 geini 原生工具

适合：**geini 已封装的能力**

例：
- 列已有技能、开关技能或 MCP → `Extensions`（`{ action: "list" }` / `{ action: "enable", type: "skill", name }`），不要用脚本去猜目录扫描
- 读技能正文与附带参考资料 → `Skill` 拿 `Location` / `Base directory`，再用 `Read` 读 references 下的文件
- 管理后台句柄 → `TaskManage` 查看状态/取消，`Wait` 等待句柄完成
- 持久记忆与检索 → `Memory` 工具

**判断标准**：动作已经是 geini 的标准工具。是的话直接调用，不要包一层 Bash/Node 脚本去调内部接口。

### 用并行 Task 子代理（由主 Agent 发起）

适合：**独立的并行探索、对比实验、交叉评审**（同一轮里发多个 `Task` 调用即并行；默认同步，全部完成后结果直接在各 `tool_result` 返回）

例：
- skill 评测：with-skill 与 baseline 两个并行 `role: "explore"` 子代理同时跑，主 Agent 自己在当轮拿到两份文本结果后写比较结论
- 多角度审查：3 个 reviewer 并发独立审一个文档

**判断标准**：动作是否需要"派活给多个独立子任务 + 等结果 + 汇总"。由主 Agent 发 `Task` 表达，不要在 skill 脚本里 spawn 子进程去启动 agent CLI 模拟多智能体（那等于绕开权限、预算与账本在裸跑编排）。Worker 子代理本身没有 `Task` 工具，别让 Worker 再嵌套派活。

### 用 Memory 或工作区文件传递状态

适合：**跨 session 或跨步骤信息传递**

例：
- skill 迭代中下一轮要记住的用户偏好/长期结论 → `Memory` 工具（跨会话长期记忆）
- 当次任务的中间数据、评测对照材料 → 工作区内文件（`Write`/`Read`），用完按用户意愿保留或清理

**判断标准**：长期可复用的事实经验进 `Memory`；临时过程数据放工作区文件，别污染长期记忆。

### 让 LLM 直接做

适合：**判断性 / 创造性 / 需要理解上下文的工作**

例：
- 给 skill 起名字、写 description
- 决定复用还是新建
- 评判两份输出哪份更好、总结迭代反馈

**判断标准**：换个输入就要换种处理方式 → 让 LLM 在 `SKILL.md` procedure 里直接做。

## 反例：错误地建了脚本

### 反例 A：写脚本扫已有 skill 列表

写个 Node 脚本硬编码读某个目录列出子文件夹名字。

**问题**：调用 `Extensions` `{ "action": "list" }` 就能拿到 geini 真实生效优先级与开关状态后的完整目录（包含覆盖关系），脚本自己扫目录反而漏掉 `~/.geini/skills`、共享目录或项目覆盖顺序。

### 反例 B：写脚本 spawn agent 进程跑 eval

写一个 `run-eval.mjs` 内部 spawn 两个 geini CLI 子进程分别跑 with-skill 和 baseline，再解析 stdout 比较。

**问题**：绕过了当前会话的工具权限、预算、用量计量与账本，还会因子进程非交互权限拒绝而静默失败。直接用同一轮两个并行 `Task` 调用（`role: "explore"`，子代理只读并在最终回复返回结果）就完成了同样的对照实验，主 Agent 直接比较返回文本。

### 反例 C：写脚本做语义反馈聚合

写脚本把模型反馈按字符串规则归类生成"改进建议"。

**问题**：判断"哪条反馈重要、根因是什么"是语义工作，让主 Agent 直接读两份评测结果做判断更准确，不需要脚本代劳。

## 总结：奥卡姆剃刀清单

写脚本前问：
- [ ] geini 原生工具已经支持了吗？（→ 直接调工具）
- [ ] 涉及多 agent 并行吗？（→ 主 Agent 同一轮发多个 `Task`）
- [ ] 涉及跨 session 状态吗？（→ 长期经验用 `Memory`，临时产物写工作区文件）
- [ ] LLM 自己做就行吗？（→ procedure 里直接写）
- [ ] 真的是确定性本地计算，且能用零依赖 Node 内置模块跨平台跑吗？

5 个问题都答完，最后一个还是 "是"，才写脚本。
