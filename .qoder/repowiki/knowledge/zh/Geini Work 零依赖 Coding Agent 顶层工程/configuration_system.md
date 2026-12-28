## 一、整体方案

Geini Work 未使用任何第三方配置库，也没有 `.env` / `*.yaml` / `*.toml`。所有运行时配置采用 **手写 TypeScript 加载器**：一个用户级主配置 `~/.geini/config.json` 提供模型、Agent、Memory、Advisor、Cron、Voice 等参数，其它能力各自维护独立的 JSON / 目录，通过统一的路径解析函数 `geiniPath()` 定位。

关键常量集中在 `src/config.ts`：
- `CONFIG_DIR` — 默认 `~/.geini`；可被 `GEINI_CONFIG_FILE`（其目录成为 CONFIG_DIR）或 `GEINI_HOME`（绝对路径）覆盖。
- `CONFIG_FILE` — 默认 `${CONFIG_DIR}/config.json`，也可由 `GEINI_CONFIG_FILE` 直接指定整条路径。
- `DEFAULTS` — 一个近乎完整的默认对象（含 provider、baseUrl、model、apiKey、maxContextTokens、compactThresholdRatio、thinkingMode、permissionMode、memory*、assistant*、advisor*、voice…），供合并时兜底。
- `geiniPath(...parts)` — 全仓库统一的「写进用户 geini 目录」辅助函数，用于所有非 config.json 的分层文件。

## 二、分层与优先级

`loadConfig(overrides?)` 是唯一的入口（`src/config.ts` L342–L459），按以下顺序合并每个字段：

1. **命令行 / 编程传入的 `overrides`**（例如 `--set key=value` 产生的 patch）——最高优先。
2. **`GEINI_*` 环境变量**（如 `GEINI_PROVIDER`、`GEINI_MODEL`、`GEINI_BASE_URL`、`GEINI_API_KEY`、`GEINI_SEARCH_*`、`GEINI_WEB_*`、`GEINI_MEMORY_*`、`GEINI_LESSONS`、`GEINI_LESSON_BUDGET` 等）。
3. **配置文件 `~/.geini/config.json`** 里的对应字段。
4. **厂商通用环境变量**：`OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL`、`OPENAI_API_KEY` / `ANTHROPIC_API_KEY`——仅当配置文件里没显式写过同 provider 的值时才生效（`sameProviderFile` 判定）。
5. **`DEFAULTS`** 兜底。

注释明确说明为什么把 `GEINI_*` 放在厂商 env 之前：Anthropic/OpenAI 的官方 env 常被 Claude Code 等工具长期设在系统上，若让它盖过配置会静默用旧端点/旧密钥触发 401。

布尔字段一律走 `envBool()`（接受 `1|true|yes|on`）；字符串字段用 `firstText()` 把空串视为「未设置」，避免 `export GEINI_BASE_URL=` 清空地址。

## 三、Schema 与校验

校验集中在 `validate(config)`（L223–L336）：

- **枚举白名单**：`PROVIDERS = ['anthropic','openai','responses','dashscope','zai-agent']`、`SEARCH_PROVIDERS`、`THINKING_MODES`、`REASONING_EFFORTS`、`PROMPT_CACHING_MODES`。
- **数值区间**：token / 字节 / 时长等必须为正整数；`turnTokenBudget`、`turnCostBudget`、`subagentTimeoutMs` 等表示「不限」时用 `0`，负数或小数抛错；比率字段限定 `(0, 1]` 或 `[0, 1)`。
- **URL 格式**：`baseUrl` 必须是 http(s) 且非空，尾斜杠会被剥离。
- **条件必填**：`provider === 'zai-agent'` 时强制要求 `agentId`。
- **pricing 表**：`validatePricing()` 只做形状校验（非负数字、币种非空、`offPeak.from/to` 必须匹配 `HH:MM`），真正计价委托给 `core/ledger.ts` 的 `resolvePricing`。
- **语音子配置**：`mergeVoiceConfig(file.voice, overrides.voice)`，schema 见 `core/voice.ts`。

## 四、写入路径（saveConfig）

`saveConfig(patch)`（L441–L459）保证：**先验证再落盘、原子替换**：
- 先 `readUserConfig()` → `{ ...current, ...patch }` → `validate(...)`。
- 只保留在 `DEFAULTS` 中出现过的键，防止未知字段污染。
- 写入用 `.tmp` + `rename()` 的原子模式，权限 `0o600`，父目录 `mkdir -p`。

交互式向导 `runConfigWizard`（`src/config-command.ts`）会在写盘前调用 `probeModel()` 检测上下文长度和 thinking mode；修改模型相关字段时，还会同步更新 `models.json` 登记表（`registerConfigModel`），避免出现「config.json 里的模型在 /models 目录中不存在」。终端向导要求 TTY，非 TTY 环境只能走 `geini config --set k=v`。

## 五、其他分层配置文件（都基于 `geiniPath()`）

同一套「全局 + 项目」两层的模式复用到多个子系统：

| 配置 | 位置 |
| --- | --- |
| 主配置 | `${CONFIG_DIR}/config.json`（可由 `GEINI_CONFIG_FILE` 重定向） |
| 模型登记 | `geiniPath('models.json')`，可用 `GEINI_MODEL_REGISTRY` 覆盖 |
| Assistant 路由表 | `assistant.json`：项目 `<cwd>/assistant.json` + 用户 `~/.geini/assistant.json`，后者 mergeRegistries 覆盖前者（`src/assistant-config.ts`） |
| Policy | `[geiniPath('policy.json'), <cwd>/.geini/policy.json]`（`src/policy.ts`） |
| MCP catalog / tools cache | `geiniPath('mcp.json')` / `geiniPath('mcp_tools_cache.json')` |
| Cron 任务 | `geiniPath(CRON_FILE)`（`src/cron.ts`） |
| Hooks | `geiniPath('hooks.json')` |
| Memory | `globalMemoryFile()` / `globalColdMemoryFile()`（`src/memory-io.ts`），冷启动回落到 `projectStateDir(cwd)` |
| Skills / Plugins | `geiniPath('skills')`、`geiniPath('plugins')` |
| SOP | `geiniPath('sops')` |
| ACP runners | `process.env.GEINI_ACP_RUNNERS \|\| geiniPath('acp_runners.json')` |

会话与工作区派生目录同样以 `CONFIG_DIR` 为根：
- `projectStateDir(cwd)` = `${CONFIG_DIR}/projects/<name>-<sha256[:8]>`，其中 name 是把路径 basename 过滤掉非法字符得到，hash 用 Windows 大小写不敏感、其余大小写敏感的 resolved path。
- `sessionsDir(cwd)`、`sessionArtifactsDir(cwd, id)`、`userProfileFile`、`history.ts` 中的历史条目等均由此派生。

## 六、Secrets 处理

- `redactConfig(config)` 把 `apiKey` 与 `voice.apiKey` 打成 `'***'`，只在日志/UI 输出时使用（CLI、Web API 均如此）。
- `saveConfig` 落盘权限固定 `0o600`；文件本身是明文 JSON，无内置加密层。
- 向导中收集 API key 使用裸模式键盘输入并回显 `*`，Ctrl+C 取消整个操作而不是清掉已有密钥。

## 七、约定（观察到的模式）

- 新配置项通常同时在 `DEFAULTS` 加默认值、在 `validate()` 加类型/范围检查、在 `loadConfig()` 显式接一层 `overrides ?? env ?? file ?? DEFAULTS`——这三处一起改是本仓库反复出现的 pattern。
- 所有写到 `~/.geini` 下的文件通过 `geiniPath()` 生成，避免各模块硬编码 homedir（`cron.ts`、`memory-io.ts`、`mcp.ts`、`plugin-manager.ts` 等均遵循）。
- 支持 `GEINI_<FEATURE>` 形式的单个开关，让 CI / A-B 测试能在不改配置的情况下切换行为（如 `GEINI_LESSONS=0` 做注入效果对照，`scripts/long-task-quality.ts` 与 `test/model-provider-keys.ts` 都在用它）。
- 无独立 secrets 管理器，也无 `.env` 自动加载：环境变量必须由外部 shell 提供。