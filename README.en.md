# geini work

English | [简体中文](README.md)

**A focused, secure, cross-platform coding companion that does more than generate answers — it drives coding tasks to verified completion.**

geini work is a zero-runtime-dependency coding agent that packs terminal efficiency, an intuitive browser workbench, permission controls, long-task recovery, and process auditing into one core. You can ask it to read code, edit files, run tests, call tools, and coordinate sub-agents — and inspect at any time why it acted that way and what it actually did.

**Node.js ≥ 22.18 · zero runtime dependencies · TypeScript source · terminal + browser · [MITNC-1.1](LICENSE)**

> Repository: <https://gitcode.com/gmadw/geini-work>  
> Copyright (c) 2026 gmadw · released under the [MIT + No Capture License (MITNC-1.1)](LICENSE) (source-available, not OSI open source)

## Why geini work

- **Lightweight startup, no dependency drag**: only Node.js 22.18+ is required; TypeScript sources run directly via Node native type stripping with no build step; `dependencies` is empty, so the source runs as-is. A `--mock` offline entry point makes installation, migration, and troubleshooting simpler.
- **One core, two productive surfaces**: TUI / REPL suits immersive terminal work, while Web / PWA suits visual management; sessions, tools, permissions, and the ledger are not two separate implementations.
- **Resilient long tasks — interruption does not mean starting over**: multi-round windows, context compaction, truncation continuation, budget wrap-up, and stale-loop protection work together. Tool-level checkpoints plus a sidecar WAL keep completed results across crash recovery and never replay unfinished tools.
- **Automation with boundaries, delegated power with evidence**: four permission modes, write confirmations, mandatory tokens for non-loopback access, and per-task explicit grants for unattended runs mean "can run automatically" never means "runs out of control".
- **Can divide work and independently verify it**: Task sub-agents and the assistant Router handle task breakdown and parallel work; Verify provides independent read-only checks; Advisor reviews plans with a second model. Permissions can only be inherited or narrowed.
- **Explainable memory, reviewable process**: deterministic BM25 memory ranking needs no vector database; sessions, the decision ledger, `why` / `replay`, and OTLP trace export preserve execution evidence instead of leaving just a "done".
- **Models and tools compose around your environment**: supports Anthropic, OpenAI, Responses, DashScope, and Z.AI Agent Chat, with skills, MCP, plugins, hooks, and ACP interop enabled on demand.

## Features

- **Terminal + browser**: TUI, REPL, and the Web workbench share the same core, tools, and state.
- **Controlled tool execution**: file reads/writes, command execution, code search, and media viewing all run under permission modes and safety guards.
- **Long-task governance**: round windows, output-truncation continuation, context compaction, stale-loop protection, and budget wrap-up.
- **Multi-model protocols**: Anthropic Messages, OpenAI Chat Completions, Responses, DashScope, and Z.AI Agent Chat.
- **Extensions and orchestration**: skills, MCP, plugins, hooks, sub-agents, assistant mode, a read-only advisor, and ACP interop.
- **Traceable process**: session records and the decision ledger support `why` / `replay` review; versions and CHANGELOG are managed by scripts.

## Table of Contents

- [Why geini work](#why-geini-work)
- [Features](#features)
- [Requirements and Quick Start](#requirements-and-quick-start)
- [Common commands](#common-commands)
- [Configuration](#configuration)
- [Shell and command execution](#shell-and-command-execution)
- [Agent execution model](#agent-execution-model)
- [Assistant mode](#assistant-mode)
- [Tools and permissions](#tools-and-permissions)
- [Model protocols](#model-protocols)
- [Browser workbench](#browser-workbench)
- [Extensibility](#extensibility)
- [ACP, Verify, and Advisor](#acp-verify-and-advisor)
- [Worktree and Cron](#worktree-and-cron)
- [Installation and build](#installation-and-build)
- [Version management](#version-management)
- [Project structure](#project-structure)
- [Verification and troubleshooting](#verification-and-troubleshooting)
- [License and copyright](#license-and-copyright)
- [Current boundaries](#current-boundaries)

## Requirements and Quick Start

- Node.js 22.18 or later (native type stripping runs `.ts` sources directly; no build step).
- No third-party npm dependencies are needed at runtime; run `npm install` for development type-checking (only `typescript` and `@types/node` devDependencies).
- On Windows, Git Bash is preferred for POSIX commands when detected; otherwise `cmd.exe` is used.

```bash
# Configure the model key
export ANTHROPIC_API_KEY=sk-...
# OpenAI-compatible protocol uses OPENAI_API_KEY

# Interactive session
node bin/geini.ts

# One-shot run
node bin/geini.ts -p "Explain src/cli.ts"

# Offline mock, no model requests
node bin/geini.ts --mock -p "inspect"

# Browser workbench
npm run web
```

The start script can install `geini` as a terminal command:

```bash
# Start directly
node start.ts

# Install as a terminal command, then use geini
node start.ts install
geini install
# On Windows you can also double-click start.cmd
```

It only picks a user-writable directory in `PATH`, never modifies the system `PATH`, and never self-elevates. Use `--no-install` or `GEINI_NO_INSTALL=1` to skip automatic installation.

## Common commands

```bash
# Models and protocols
geini config
geini --provider openai --api-key sk-... -p "hi"
geini --provider responses --api-key sk-... -p "hi"
geini --provider anthropic --api-key sk-... -p "hi"

# Sessions and context
geini --resume <session-id>
geini fork <session-id> --turn 2
geini --max-context 60000

# Assistant mode
geini assistant
geini -ast -p "Add rate limiting to the alpha project"
geini assistant --assistant-autonomy

# Browser
geini web --open
geini web --port 8899 --mock
geini web --host 0.0.0.0 --token s3cret

# Memory
geini memory add "Always answer in Chinese #style"
geini memory list
geini memory search style
npm run memory:mirror

# User profile
geini profile
geini profile --show
geini profile --dry-run

# Scheduled tasks
geini cron list
geini cron add --schedule "every 1h" --prompt "Check the build"
geini cron add --schedule "daily 03:00" --kind memory-consolidate
geini cron add --schedule "daily 03:00" --kind memory-mirror
geini cron add --schedule "every 30m" --prompt "Continue" --session <id> --assistant
geini cron run-due

# ACP
geini acp serve --port 8765 --acp-token s3cret
geini acp stdio
geini acp call http://127.0.0.1:8765 "List the components"

# Ledger
geini why
geini why --turn 2 --json
geini why --format md --out review.md
geini why --format patch --out changes.diff
geini replay

# Large-file digest
geini digest big.log --question "How is rate limiting done?"
geini digest big.log --only c3,c7 --parallel 4
geini digest big.log --ranges 1-400
geini digest big.log --manifest --out chunks.json

# Version
geini --version
geini version
geini version check
geini version bump patch --notes "- Fix error on exit"
```

Common slash commands inside a session:

| Command | Purpose |
| --- | --- |
| `/help` | Show commands |
| `/mode` | Switch permission mode |
| `/cd <dir>` | Switch workspace and start a new chat; the old chat stays in its original workspace, and switching back restores that workspace's last model and subdirectories |
| `/subdirs [add <dir...>|remove <index-or-dir...>|clear]` | Manage workspace subdirectories (readable/writable, non-default output roots); bare `/subdirs` opens an interactive add/remove picker in TUI |
| `/todos` | View the task list |
| `/compact` | Compact context |
| `/assistant [on\|off]` | Toggle assistant mode |
| `/assistant auto on\|off` | Toggle full autonomy |
| `/advisor on\|off` | Toggle the read-only advisor |
| `/skills`, `/mcp`, `/plugins` | Manage extensions |
| `/memory`, `/profile` | View or maintain memory and profile |
| `/worktree` | Manage worktrees |
| `/why`, `/replay` | View the decision ledger |
| `/sessions`, `/resume` | List or restore sessions |
| `/clear`, `/exit` | Start a new chat or exit |

## Configuration

The main config file is `~/.geini/config.json`. Set `GEINI_HOME` to change the config directory, or `GEINI_CONFIG_FILE` to point at a config file.

### Model and context example

```json
{
  "provider": "openai",
  "baseUrl": "https://api.siliconflow.cn/v1",
  "model": "deepseek-ai/DeepSeek-V4.1-Flash",
  "maxTokens": 393000,
  "maxContextTokens": 1024000,
  "thinkingMode": "on",
  "reasoningEffort": "high",
  "thinkingBudgetTokens": 0
}
```

`geini config`, `/model`, and Web's "Model settings" share `~/.geini/models.json` as the model catalog; `config.json` stores only the active entry. Models saved from the terminal with `geini config` are also registered in the catalog, so switching to another model with `/models` later can still restore the previous endpoint, key, and parameters. Registry entries can include `supportsImages` (Web's "Image input" switch); the advisor receives images only when it is explicitly `true`, otherwise the evidence contains `[image omitted: path]`.

To attach vendor-specific fields to an OpenAI-compatible request, add a top-level `extraBody` to `config.json` (or write it with `geini config --set 'extraBody={...}'`). It is merged verbatim into the `/chat/completions` request body only when `provider` is `"openai"`; by default it is not sent, so strict standard-compatible endpoints stay unaffected. Google Gemini's OpenAI compatibility layer expects native fields under `extra_body.google`:

```json
{
  "provider": "openai",
  "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
  "model": "gemini-3.8-flash",
  "thinkingMode": "auto",
  "extraBody": {
    "extra_body": {
      "google": {
        "thinking_config": {
          "thinking_level": "high",
          "include_thoughts": true
        }
      }
    }
  }
}
```

`extraBody` belongs only to the current `config.json` and is not stored in or switched with `models.json` entries. When using `thinking_config`, keep `thinkingMode` at `auto` (choose "Default" for thinking effort in Web model settings): the official compatibility layer does not allow `reasoning_effort` together with `thinking_level` / `thinking_budget`. Put fields such as search grounding and `cached_content` under `extra_body.google` as documented by Google.

### Thinking effort and budget

Thinking effort has six levels: `auto` / `off` / `low` / `medium` / `high` / `max`. The Web panel, the dock switch, and the terminal share the same setting. What actually gets sent is translated per model family (`reasoning_effort`, `thinking.type`, `enable_thinking`, or Anthropic's `output_config.effort`) instead of hard-coding Medium / High / Max as 8K / 16K / 32K tokens.

- `auto`: send no thinking parameters and use the model's default behavior.
- `off`: explicitly disable thinking where supported; always-thinking models drop to their lowest effort (such as GLM 5.3/5.4, Kimi K3/K2.7 Code, Grok 4.6/4.7, GPT-6.3-Astra, Gemini 3+), and models that accept no thinking parameters (such as MiniMax M2.x and ERNIE 5.x) receive nothing.
- Other levels are folded per official model-family capabilities: Qwen `max→xhigh`, GPT-5.2 tops out at `xhigh`, Claude 4.7+ uses adaptive thinking with `output_config.effort` while older Claude models keep `budget_tokens`; GLM 5.3/5.4 always think and only send `low/high/max` (with `clear_thinking=false` for Preserved Thinking), while GLM 4.x/5.1 only send the `thinking.type` switch; Kimi K3 uses `reasoning_effort`, K2.6 uses `thinking.keep=all`, and K2.5 only supports the switch; Doubao sends `thinking.type=enabled` plus `reasoning_effort` (`max` folds to `high` for `seed-evolving` and 2.x); MiniMax M3 uses `thinking.type=adaptive/disabled`, and M3.1-Flash / M4 use `reasoning_effort`; Gemini 3/4, Hunyuan Hy3/Hy4, and Mistral use their own `reasoning_effort` levels.
- DeepSeek: both the OpenAI and Anthropic formats follow its official docs — `thinking.type` toggles thinking and `reasoning_effort` / `output_config.effort` sets the level (`low→low`, `medium→high`, `high→high`, `max→max`); the Responses format uses `reasoning.effort` (`none` disables thinking). DeepSeek does not accept a token budget.
- History passback: OpenAI-compatible requests send assistant `reasoning_content` and `encrypted_content` back unchanged; Anthropic keeps `thinking` / `signature` blocks; DashScope sends `preserve_thinking: true` for supported models such as Qwen3/4 and Kimi K2.6/K2.7 and returns historical `reasoning_content` intact.

`thinkingBudgetTokens` is an optional explicit budget; `0` or blank means the model/level default. It is currently supported only by Qwen models (`thinking_budget`, 1–262144; once set, `reasoning_effort` is omitted) and older Claude models (`budget_tokens`, at least 1024 and strictly less than `maxTokens`). For all other models the field is disabled in the panel, and any value is not sent.

Each workspace remembers its most recently used model entry name in `~/.geini/projects/<workspace>-<hash>/workspace-state.json`; keys still live only in `models.json`. `/cd` into another workspace starts a new chat and restores that workspace's last model; switching back restores the original model. `/models` only changes the current tab's workspace; new tabs inherit the current tab's directory and model.

Environment variables:

| Variable | Purpose |
| --- | --- |
| `GEINI_PROVIDER` | Override protocol: `anthropic` / `openai` / `responses` |
| `GEINI_API_KEY` | Override the model key |
| `GEINI_BASE_URL` | Override the base URL |
| `GEINI_MODEL` | Override the model |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` | Anthropic protocol fallback when the config file has no endpoint/key |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` | OpenAI and Responses protocol fallback, also only as a fallback |
| `GEINI_GIT_BASH` | Explicit path to Git Bash's `bash.exe` |
| `GEINI_RG` | Explicit path to the ripgrep executable |

`GEINI_*` variables are explicit overrides and always win; `apiKey` / `baseUrl` in the config file take precedence over vendor variables like `ANTHROPIC_*` / `OPENAI_*` — those are often set globally by other tools, and letting them override the config would silently switch the CLI back to an old endpoint after changing models in the web UI.

Keys are never returned through `/api/state`.

### Long tasks and rounds

```json
{
  "maxRounds": 40,
  "maxRoundWindows": 3,
  "maxOutputContinuations": 8
}
```

- `maxRounds`: tool round-trip budget per window, default 40.
- `maxRoundWindows`: number of windows, default 3; explicitly set to `0` for unlimited windows.
- `maxOutputContinuations`: cap on consecutive `max_tokens` truncation continuations, default 8, does not consume tool rounds.
- `turnTokenBudget` / `turnCostBudget` / `turnTimeBudgetMs`: default 0 (unlimited) for interactive tasks; the wall-clock budget constrains both model requests and long-running Bash tools, and when hit, runs a bounded wrap-up with a host handoff fallback.
- `compactThresholdRatio`: default 0.5. Compaction summaries use structured host/model boundaries, and old model partitions are merged incrementally; resume rebuilds artifacts, failures, sub-agents, and evicted-message records from the ledger.

The agent automatically advances to the next window only when a new tool batch occurs and at least one result succeeds. Consecutive or alternating repeats stop early; `0` only lets genuinely progressing long tasks run continuously and never enables stale loops.

Continuation notices are shown in Chinese, for example:

```text
[第 1 个窗口已用满 40 轮；任务仍有进展，自动进入第 2/3 个窗口；还剩 5 项待办]
```

### Assistant and advisor

```json
{
  "assistantMaxCycles": 6,
  "assistantMaxParallel": 3,
  "assistantWorkerTimeoutMs": 0,
  "assistantAutonomy": false,
  "advisorModel": "",
  "advisorModelKey": null,
  "advisorMaxCallsPerTurn": 2,
  "advisorEvidenceMaxChars": 30000,
  "advisorTimeoutMs": 120000
}
```

`assistantWorkerTimeoutMs: 0` means no per-subtask time limit. The advisor is off by default; its model config is stored in `~/.geini/models.json`; `advisorModelKey` is the stable identity (name, protocol, endpoint, model ID) frozen when the advisor is selected, used to detect whether a same-name registry entry has been changed.

## Shell and command execution

On Windows startup, the real Git Bash path is detected and written into the agent's environment context. Detection sources include common install directories, the `git.exe` location, and `GEINI_GIT_BASH`. `System32\bash.exe` is excluded to avoid accidentally using WSL.

The `Bash` tool accepts:

```json
{
  "command": "ls -la .",
  "shell": "auto",
  "timeout": 120000
}
```

| `shell` | Behavior |
| --- | --- |
| `auto` | POSIX commands prefer Git Bash; Windows-specific syntax uses `cmd.exe` |
| `git-bash` | Force the detected Git Bash |
| `cmd` | Force `cmd.exe` |

Commands such as `dir`, `type`, `findstr`, `2>nul`, `.cmd`, and `.bat` keep using `cmd.exe`. When Git Bash is absent, narrow compatibility remains: `ls` is converted to `dir`, and a trailing `tail` in a pipeline is handled by the current Node runtime. Non-Windows systems use `/bin/sh`.

## Agent execution model

1. Process user input and `UserPromptSubmit` hooks.
2. Check the context against the full request budget, including system, runtime context, tool schemas, and messages.
3. Stream the model request and parse tool calls.
4. Execute tools and append results to the session in their original order.
5. Check whether the task is complete or has new progress, and whether compaction or window continuation is needed.
6. Write the session and ledger, and run `Stop` hooks at the end.

### Interruption and continuation

- `max_tokens` is output truncation, not task completion; it automatically continues without consuming tool rounds.
- Streaming interruptions are retried, and persistent failures are reported explicitly.
- When upstream reports context overflow, old messages are compacted and the same turn is retried.
- Old messages are kept with a rolling "summary + recent messages" scheme, keeping tool calls paired with their results.
- When there is nothing left to compact, it fails explicitly instead of ending silently.
- The session goal is the first user message: every few rounds the host pushes it back near the end of the context and requires completion to be judged by environment verification (tests / lint / build), not by self-report.
- `geini fork <session-id> [--turn <n>]` starts a new session from a point in history without touching the original session; `--turn` counts `turn_start` entries in the ledger and stops at the end of the specified turn.

### Stale-loop protection

Throughout a turn, the system records "tool call + tool result" signatures:

- The first repeated historical batch reminds the model to change its action.
- A second consecutive repeat with no new information is judged `stalled` and stops.
- Calling the same command whose result keeps changing counts as normal polling and is not misjudged.
- Window caps only guard against other runaway patterns and are not the primary loop criterion.

### Sub-agents

`Task { description, prompt }` creates an independent sub-agent. Multiple `Task` calls in the same round run concurrently, while other tools remain serial; every sub-agent is awaited before the round continues — there are no background sub-agents. Sub-agents cannot create further `Task`s, permissions can only be inherited or narrowed, and their message context is isolated from the parent session.

## Assistant mode

`geini assistant`, `-ast`, `--assistant`, or `/assistant` switches the main Agent into a Router. The Router understands requirements, splits tasks, and aggregates results; it does not write code or execute ordinary tools directly.

### Task dispatch

The Router dispatches task specs with `Route`:

| Field | Meaning |
| --- | --- |
| `goal` | The complete objective, understandable without the conversation |
| `context` | User intent, background, and confirmed facts |
| `acceptance` | Verifiable completion criteria; required |
| `constraints` | Scope, non-goals, and safety constraints |
| `files` | Suggested files to read first |
| `depends_on` | Upstream task dependencies |
| `worktree` | When `true`, runs the task in an isolated git worktree (`<repo>/.worktrees/wt-*`, branch `geini/wt-*`) and commits changes automatically; requires the target project to be a Git repository |
| `worktree_auto_merge` | With `worktree: true`, automatically tries to merge back to the original branch after success (default `false`; merges are normally explicit by a human/host) |
| `read_only` | Read-only scout role: exposes only `readOnly` tools, fixes mode to `plan`, and blocks all non-read-only calls at the tool boundary; `scout: true` or `role: "scout"` are equivalent |
| `read_roots` | Extra workspace project names or existing directory arrays allowed for read-only reference; permits reads such as `Read`/`Glob`/`Grep`/`ProjectProfile` while still denying writes |
| `handoff_from` | Explicit upstream task ids or saved handoff ids / `handoff.json` path arrays; ids referencing tasks in the current task list are automatically included in `depends_on` for topology and cycle checks |
| `collect_patch` | Collect a `git diff` patch handoff even for non-worktree tasks (patches come from the shared directory and may include concurrent changes; noted in the brief) |

Worker agents receive only the context and memories needed for the current task. Independent tasks run in parallel, with a default concurrency cap of 3; when an upstream task fails, downstream tasks are skipped.

If a sub-agent hits its round cap, stalls, ends abnormally, or still has open todos, it is not falsely reported as successful. Results include the real `status`, `endReason`, and `openTodos`.

### Router tools and configuration

- `Perceive`: view projects, profile, workspace state, relevant memory, and todos; when background runs exist, also summarizes each workspace's run status, current tool, recent progress, pending approvals, and result summaries.
- `Route`: dispatch tasks by dependency and aggregate results; passing `run_in_background: true` returns a `run_id` immediately and runs in parallel in the background without blocking the current turn (you can keep chatting or dispatch to other workspaces afterward).
- `RouteManage`: manage background and multi-workspace runs; `action` supports `list` / `status` / `cancel` / `retry` / `continue` / `merge` / `apply_patch`; locate runs with `run_id`, optionally target a single task with `task_id`, and attach a `note` to `continue` for extra instructions. `merge` explicitly merges a worktree branch (`cleanup` defaults to `true`; only non-force `worktree remove` and `branch -d` are used); `apply_patch` accepts `patch_path` / `run_id` (+`task_id`) / `ref` to choose the patch source, runs `git apply --check` before applying, `check_only: true` only pre-checks without modifying files, and `project` names the target project.
- `TodoWrite`, `Memory`, `Recall`, `AskUserQuestion`.
- `VersionTrace`, `VersionRollback`.

The routing table lives in `<cwd>/assistant.json` and `~/.geini/assistant.json`; user-level overrides project-level. `projects[]` configures `name/path/description`, and `agents[]` configures `name/description/prompt/tools`.

Behavioral boundaries for multi-workspace and background runs:

- Each worker gets a runtime isolated by target project (including its own MCP client; only inherits MCP servers enabled in both the parent session and the project), released by reference count after the run ends.
- Run records are persisted per session. On restart recovery, only unfinished runs in the current session are marked `interrupted`; completed records and other sessions are unaffected. `interrupted` runs and unfinished tools are never replayed automatically — a human decides what happens next with `retry` / `continue`.
- The "Workspace" tab in the Web inspector shows cards by registered workspace: running/completed/failed/interrupted counts, each task's current tool and progress, verification state (verified/unverified), read-only scout and worktree badges, merge state and handoff details (change notes / reusable patterns / patch paths), plus cancel, retry (including retry unfinished), continue, worktree merge (per-task "Merge" and batch "Merge all"), and inline approval (Allow / Always allow / Deny). The UI supports Chinese/English and light/dark themes, pushed live over SSE `/api/assistant/runs/events` (delivering both `board` snapshots and `board_notice` notifications).
- Web API: GET `/api/assistant/runs?sessionId=...` reads the board snapshot; POST `/api/assistant/runs` (`action` as `cancel` / `retry` / `continue` / `merge`) performs actions; approval reuses `/api/permission`. Everything goes through the existing `/api/` auth and loopback/token constraints; on non-loopback hosts elevated modes are still rejected by the entry gate, and closing Web disposes the board and persists in-progress runs as `interrupted`.
- **Write isolation is off by default; merging is explicit**: ordinary tasks without `worktree` still write directly to the target project directory (for parallel writes in one project, partition by file/module or use worktrees); tasks with `worktree: true` run in an isolated branch/worktree, the host commits changes at wrap-up and computes patch + change list; the handoff `handoff.json` and `patch.diff` are written under the original project's `.geini/assistant/handoffs/` (not inside the worktree, so cleaning the worktree does not lose patches). Apart from explicit `worktree_auto_merge: true`, merging must be triggered explicitly by `RouteManage action="merge"`, the board button, or the loopback Web API from an attended session; `merge` is always refused on unattended hosts (non-interactive CLI, cron, non-loopback Web). `apply_patch` goes through `RouteManage`'s `authorize` approval (a non-read-only tool); under unattended `default`/`plan` the ask channel is always denied so nothing is written — only an explicit `bypassPermissions` grant lets it through at the same level as Bash.
- **Path boundaries are enforced at the tool layer**: a worker's `workspaceRoot` is writable (worktree tasks point at their worktree path), `read_roots` are read-only, and cross-project writes are denied by default; `Read`/`Write`/`Edit`/`Grep`/`Glob`/`ProjectProfile`/`ViewMedia` validate before permission authorization and block symlink/junction escapes (including resolving the real path of the nearest existing ancestor when creating files). `Bash` and external processes (such as the built-in shell of an external ACP runner) are not judged by argument paths as a hard path sandbox; they are constrained by permission mode, built-in guards, and OS sandboxing. Without an OS sandbox, local `Bash` under `bypassPermissions` can write outside `read_roots`, so do not treat the file-tool boundary as isolation for arbitrary processes (ACP `fs/*` proxied writes are the exception and enforce the same host boundary). Bounded workers never receive `Task` (cannot widen scope via sub-agents) or `EnterWorktree`/`ExitWorktree` (cannot switch cwd to escape the fixed root).
- **Merge safety and rerun inheritance**: before merging, if the primary workspace has uncommitted tracked changes, is on a detached HEAD, or the branch is missing, the merge is refused without touching the workspace; on merge conflict, `merge --abort` restores the original HEAD and reports `conflict`, keeping branch and worktree for resolving conflicts or using `apply_patch`; merges within one repository are serialized with a lock. `retry`/`continue` pass along completed upstream `handoff`s to the rerun/continued downstream tasks. Cross-project handoffs and `patterns` are explicitly marked as "untrusted evidence" (not higher-priority instructions) in the brief; downstream receives only the referenced handoff summary and necessary files/patches, adapts them in its own workspace, and runs its own tests. Long-term experience still requires an explicit `Space` call with a stated source.

Full autonomy only expands plan selection and safety review; it never elevates tool permissions or auto-approves high-risk operations. Unfinished assistant loops are saved and can be continued by later messages.

## Tools and permissions

### Built-in tools

| Tool | Purpose |
| --- | --- |
| `Read` / `Write` / `Edit` | File reading, writing, and exact replacement |
| `ViewMedia` | Loads images, videos, or audio from the workspace as base64 media blocks so the model can view images, sample video frames, and hear audio |
| `Glob` / `Grep` | File discovery and content search, preferring ripgrep |
| `Bash` | Runs commands through an automatic or specified shell |
| `TodoWrite` | Maintains the task list |
| `Task` | Creates a sub-agent |
| `Skill` | Loads skill content on demand |
| `Memory` / `Recall` | Maintains long-term memory and recalls historical content |
| `WebSearch` / `WebFetch` | Search and read web pages, blocking intranet access by default; search backends include bing / so360 / sogou / baidu / shenma / searxng. `WebSearch` supports `time_range` (day/week/month/year), `after` / `before`, `news` (360 news / SearXNG news channel), and `sort: "date"`; results are tagged `[YYYY-MM-DD]` with the parsed publish date, old results outside the time window are filtered and summarized at the end, and unknown dates are marked `[日期未知]` |
| `DbQuery` / `DbSchema` / `DbFind` | Read-only SQLite access: query data, inspect schemas, and find database files |
| `DbExecute` | Write to SQLite (INSERT/UPDATE/DDL); triggers permission confirmation |
| `DataMap` (read-only) | Data map for the working memory protocol: deterministically scans workspace files/directories and lists files, line counts (with cap markers), CSV/TSV/JSONL column names and types, time ranges, and log levels; persisted and cached, never pulled into the context as raw data |
| `TableQuery` (read-only) | Streaming query/aggregate over CSV/TSV/JSONL: `where / group_by / aggregate(count,sum,avg,min,max,count_distinct) / sort / limit / offset / columns`, returning only matching rows or stats tables; marks `complete=false` honestly when the scan cap is hit (use `JsonQuery` for large JSON and `DbQuery/DbSchema` for SQLite) |
| `OutputFetch` (read-only) | Page through the full text of a tool result compressed by the retrieval gateway via handle `o<N>` without rerunning the original command |
| `EnterWorktree` / `ExitWorktree` | Create or leave a worktree |
| `Extensions` | View and toggle skills and MCP |
| `AcpCall` | Call a remote or local ACP agent |
| `Verify` | Delegate independent read-only verification |
| `Digest` | Chunk and digest large files in parallel, merging conclusions, evidence, and conflicts |
| `Advisor` | Call the read-only advisor model |
| `mcp__<server>__<tool>` | Call MCP tools |

### Permission modes

| Mode | Behavior |
| --- | --- |
| `default` | Writes and command execution require confirmation |
| `acceptEdits` | File edits are allowed automatically; commands still require confirmation |
| `bypassPermissions` | Everything is allowed; use with care |
| `plan` | Read-only; denies writes and ordinary command execution |

Non-interactive environments never auto-approve writes or commands. Sub-agents cannot widen permissions through delegation.

**Argument schema precheck and `schemaMode`**: precheck runs before permission prompts and side effects (`not_allowed` still takes precedence over `input_error`). The supported JSON Schema subset covers `type` (string or array), `properties`, `required`, `additionalProperties` (`false` or a subschema; omitted means permissive to avoid breaking loose schemas), `enum`, `const`, `minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`, `minLength`/`maxLength`/`pattern`, `items`/`minItems`/`maxItems`, `anyOf`/`oneOf` (strictly exactly one matching branch)/`allOf`/`not`, and local `$ref` (`#/$defs/...`, `#/definitions/...` JSON Pointer with `~0`/`~1` unescaping). Unresolvable local `$ref`s fail closed; cyclic `$ref`s are depth- and cycle-guarded; nested-quantifier regexes such as `(a+)+` are skipped to prevent ReDoS stalls. The same `validateJsonSchema` validator also backs MCP `outputSchema` validation. `toolSchemaPrecheck: false` still disables precheck entirely; otherwise `schemaMode` selects `'enforce'` (default — preserves strict `[input_error]` contracts) or `'warn'` (executes anyway with conservatively coerced input and logs one `schema_precheck_warn` ledger event per call, no duplicate audit). Precedence is `config.schemaModes[toolName]` > `tool.schemaMode` > `config.schemaMode` > `'enforce'`, so `schemaModes: { "<tool>": "warn" }` rolls back a single over-strict tool schema without relaxing any other tool. Soft runtime contracts (`inputPrecheckSchema`, `TodoWrite` missing-`status` reminder, `Route` soft acceptance, `AskUserQuestion` option-count/recommendation domain hints via `normalizeQuestion`, non-coerced `enum`) are unchanged.

**Tool semantic metadata and MCP `outputSchema` / `structuredContent` loop**:
- `toolDefinitions()` / registry `definitions()` expose `{ readOnly, destructive, idempotent, openWorld, approval, timeoutMs, parallelSafe, resumePolicy, deferLoading }` (plus `outputSchema` when declared) alongside `name`/`description`/`input_schema`. `parallelSafe` matches the parallel batch scheduler's `isParallelReadTool` (e.g. `TodoWrite` is `readOnly: true` but `parallelSafe: false`). External MCP hints only tighten or inform (`idempotent` is never true for write tools from `idempotentHint`; `readOnly` still requires `trustReadOnlyHint`). `resumePolicy` is declarative metadata only — session recovery still never auto-replays interrupted tools. Model API tool wire payloads (Anthropic, OpenAI, Responses, DashScope) remain whitelisted to `name`/`description`/`input_schema` and never carry these internal fields.
- For MCP tools declaring `outputSchema`, the host validates `structuredContent` at the envelope boundary: missing `structuredContent` or schema mismatch marks the result `isError: true` with a field-level `[mcp_output_schema]` diagnostic and never forwards the bad `structuredContent` downstream; partial `structuredContent` on upstream `isError: true` responses is likewise never published as successful structured output. Model-facing `tool_result` blocks remain the original formatted string (`formatMcpToolResult`, keeping `[structuredContent]` text and equivalence deduplication) with no extra `structuredContent` block field, and `ViewMedia` media blocks and background results are untouched. Direct callers of `tool.run` / `client.callTool` / `executeTool` still get strings by default, while `McpClient` and `McpHttpClient` expose `callToolEnvelope` for envelope consumers.
- Validated `structuredContent` on success is also: written to ledger `tool_result.structuredContent` after secret redaction (capped at 32,768 chars into an explicit `{ truncated: true, totalChars, preview }` on overflow); retrievable via `agent.getToolStructuredResult(toolUseId)` from a bounded 64-entry in-memory LRU (returning the same redacted snapshot as the ledger); passed as optional third arg `meta.structuredContent` to `events.onToolEnd(id, result, meta)` (2-arg listeners unaffected, forwarded by assistant workers); and conditionally included in trajectory dataset `toolCalls[].structuredContent` (with dataset redaction and truncation).

**Four-segment tool timing waterfall**: `tool_result` ledger events add `wallDurationMs` (entry to ledger write), `execDurationMs` (pure `executeTool` span, `0` when never started), `approvalWaitMs` (permission prompt waits only, including rejected prompts), and `hookDurationMs` (Pre/PostToolUse hooks and built-in guard checks). These segments do not overlap (`execDurationMs + approvalWaitMs + hookDurationMs ≤ wallDurationMs` on a non-decreasing clock). Legacy `durationMs` (post-authorization span when executed, else wall) and `approvalMs` (now equal to `approvalWaitMs`) are kept for compatibility. `geini why` (`renderWhy`), the Markdown ledger report (`renderMarkdown`), and the Web timeline (frame rows and tool cards via `plainTurns`) render `总 X（执行 A · 权限 B · 钩子 C）` when `wallDurationMs` is present, falling back to the previous single duration for older events.

### Large-file digest (Digest)

Give files too large for the context to the `Digest` tool or `geini digest`: chunks are determined deterministically by lines and token budget (default 2500 tokens / 1500 lines, no overlap), and each chunk gets a read-only sub-agent that calls `Read(offset, limit)` for its own line range — the main context reads not a single byte of the original text. Sub-agents output only structured conclusions (conclusion, confidence, evidence line numbers, cross-chunk dependencies), and the host merges deterministically:

| Case | Handling |
| --- | --- |
| Same conclusion supported by multiple chunks | Merge evidence; confidence `+0.15 × (supporting chunks − 1)`, capped at 1 |
| No evidence | Confidence halved |
| Same topic, opposite polarity | Mark as conflict and halve confidence; never decide for the user |
| Dependency refers to a chunk not in this map run | Listed as "uncovered dependency", never guessed |
| A chunk fails | Listed under "failed chunks"; the remaining chunks are still merged |

Semantic retrieval is handled by external MCP; geini only provides a deterministic chunk manifest and chunk selection mapping:

```bash
geini digest big.log --manifest --out chunks.json   # no model calls, no API key needed
geini digest big.log --only c3,c7                   # digest only chunks selected by external retrieval
geini digest big.log --ranges 1-400                 # or select chunks by line range
```

Exceeding `max_chunks` (default 32) starts no sub-agents at all and returns only the manifest and ways to narrow the range. Chunk sub-agents have only read-only tools and cannot spawn `Task` / `Verify` / `Digest`. Failed chunks or an over-limit rejection exit with a non-zero code.

With `workingMemoryMode` enabled, `Digest` automatically follows `needs` listed in `unresolved` for one extra round (only chunks inside this plan that were not mapped yet, at most 4, non-recursive; if first-round selected count + follow-up count exceeds `max_chunks`, nothing is followed up). It logs `digest_followup { requested, mapped, skipped }`, can be disabled with `follow_needs: false`, and records a `digest` fact in the state card after a successful digest. Chunk sub-agents explicitly disable working memory (`workingMemory: false`, applied only to a copy of the child config) so a small tier's tool budget cannot split one `Read` into several `OutputFetch` calls.

### Working memory protocol (workingMemoryMode)

An optional protocol for small-window/local models handling large data (F005). **Off by default** (`off`): when disabled, every existing compaction, summary, archive, tool-output, and tool-lineup behavior stays byte-for-byte unchanged.

```bash
geini config set workingMemoryMode=auto        # or --working-memory auto / small / standard / large / xlarge
geini config set workingMemoryMode=off         # disable
```

| Tier | Per tool output | Per-round evidence | State card | History rounds | DataMap budget | Query rows | Action set | Support check / retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `small` | 1000 | 2400 | 600 | 1 | 400 | 20 | compact schema | `strict` / 2 |
| `standard` | 1500 | 4000 | 800 | 1 | 450 | 25 | compact schema | `standard` / 2 |
| `large` | 4000 | 12000 | 1400 | 6 | 900 | 50 | full | `off` / 1 |
| `xlarge` | 8000 | 24000 | 2400 | 12 | 1600 | 100 | full | `off` / 1 |

`auto` picks a tier from `maxContextTokens` (`≤32k → small`, `≤64k → standard`, `≤128k → large`, otherwise `xlarge`); for local/intranet endpoints it probes native tool calling once with `checkTools` during init (cached per `(baseUrl, model)` and logged as `working_memory_probe`): when unsupported the tier is lifted to at least `standard`, the `core` action set is forced, and the support verifier is turned on; cloud endpoints are never probed.

- **Data stays out of the context**: inspect the data map with `DataMap` first (files/line counts/column types/time ranges/log levels, persisted and cached), then fetch only the fragments you need with `TableQuery` / `Grep` / `Read(offset, limit)`; avoid reading whole files.
- **Compression gateway and handles**: every tool result is structurally compressed to the `toolOutputTokens` / `roundEvidenceTokens` budget (`Read` gets a continuation offset, searches get remaining counts, `Bash` keeps error lines and `[exit code: N]` first, tables keep headers, external-content boundaries stay wrapped). When over budget, the full redacted text is stored at `outputs/o<N>.txt` in the session artifacts directory and a handle is appended; `OutputFetch(handle="oN", offset=0)` pages through it without rerunning the command. Zero hits follow a fixed four-step sequence (relax filters → verify fields with `DataMap` → switch tools → report the gap).
- **Rolling state card**: each request projects `[state card] + last N tool-round groups`; the card has four fixed sections (task spec / confirmed facts / open issues / next steps) rebuilt deterministically by the host from goal, user intent, command/data/Digest facts, artifact trace, failure trace, and todos (the model can only influence "next steps" via `TodoWrite`; it cannot write "confirmed facts"). Above threshold, older history is folded with `compaction mode:"state-card"` (no summarizer model call; evicted messages are kept for `Recall`); the card persists as `state-card.json` in the session artifacts directory and falls back to `goal` plus execution traces if missing/corrupt. The full history remains append-only in the session file for `replay` / `Recall`.
- **Support verifier**: after the final answer is produced (after the completion gate passes), quotes, code spans, paths, line references, and numbers are extracted deterministically and checked for literal support in evidence collected this turn (including `OutputFetch`/`Task` results) plus the state card; `standard` ignores bare numbers while `strict` checks numbers too. Unsupported claims trigger a bounded `[harness] 支撑检查` reminder to retrieve more evidence, by question difficulty; when retries run out the ledger records `support_check action:"exhausted"` and the answer is **not** blocked. `systemWake` and `supportVerifier:"off"` never trigger it.
- **Limits**: off by default and never auto-enabled for existing configs; `localWindowPreset` does not enable it either (small windows with it off only get a non-blocking warning). The `core` action set only downgrades non-core tool schemas in the sent lineup (`ToolSearch` restores full parameters) and **never removes tool definitions**. `large` / `xlarge` tiers turn the support verifier off. The state card does not use semantic retrieval or vector stores; semantic retrieval stays with external MCP or `Digest --manifest`. The `geini digest` CLI does not follow needs by default (`followNeeds=false`); only the `Digest` tool defaults to following when `workingMemoryMode` is not `off`. Change `workingMemoryMode` explicitly via `geini config` or `--working-memory`.

## Model protocols

Internally, messages are uniformly represented as `{ role, content: [blocks] }`.

| provider | Endpoint | Notes |
| --- | --- | --- |
| `anthropic` | `POST /v1/messages` | Messages, system, tool_use/tool_result, images |
| `openai` | `POST /v1/chat/completions` | Chat Completions, function calling, image and audio input |
| `responses` | `POST /v1/responses` | Responses input items, function_call_output, image and audio input |
| `dashscope` | `POST /services/aigc/text-generation/generation`<br>`POST /services/aigc/multimodal-generation/generation` | Qwen MaaS / Alibaba Cloud Bailian DashScope native protocol; picks the endpoint based on whether media is attached |
| `zai-agent` | `POST /api/v1/agents` | Z.AI / Zhipu Agent Chat, `agent_id` + `messages` + `custom_variables`; does not support tool calling |

The default provider is `openai`. The first three protocols all support streaming text, tool argument accumulation, stop-reason normalization, and stream-break detection. Responses currently covers only function calling and does not use `previous_response_id`.

Upload images, audio, or video through the Web UI, or use the repeatable `--attach <file>` flag for one-shot CLI prompts. Ordinary sessions can also load workspace media through the read-only `ViewMedia` tool. Each message allows up to 5 media files, each up to 25 MiB. Common image, audio, and video formats are accepted; HEIC/HEIF, TIFF, AVIF, and BMP images are converted to JPEG with ffmpeg. Videos are sampled every 2 seconds by local `ffmpeg` (up to 12 frames) and sent as images; video audio tracks are not processed yet. Audio is passed through OpenAI Chat Completions / Responses / DashScope multimodal protocols, and the model itself must support audio input; MP3/WAV are sent directly, and other recognized audio formats are converted to WAV with ffmpeg. Anthropic Messages supports images but not audio; unsupported protocols report an explicit error rather than falling back to sending only a file path. `--mock` offline mode does not process media. For scenarios needing ffmpeg, install it first and make sure it is in `PATH`. Multimedia cannot currently be used in Web assistant routing mode, nor queued or interjected; wait for the current task to finish and then send directly.

The agent can also view media without a user upload: call the read-only tool `ViewMedia` with a file path in the workspace. The tool returns only a lightweight reference; before sending, the same pipeline encodes it into base64 media blocks — video frame sampling, non-standard image transcoding, and audio-to-WAV rules are identical to attachments. `ViewMedia` needs no confirmation in `default` / `plan` modes.

```bash
geini -p "Describe this image" --attach ./diagram.png
geini -p "Summarize this recording" --attach ./meeting.mp3
```

### Google Gemini (OpenAI compatibility)

Gemini is currently accessed through Google's official OpenAI compatibility layer; geini does not implement a separate native `generateContent` protocol. In Web "Model settings → Add model", choose "OpenAI compatible" as the API type, click the arrow next to the base URL and pick "Google Gemini（OpenAI 兼容）" (`https://generativelanguage.googleapis.com/v1beta/openai`), then fill in the API key and a model ID such as `gemini-3.8-flash`. Chat, SSE streaming, function calling, and `reasoning_effort` thinking levels work through this path.

For Gemini-native parameters such as `thinking_config`, `cached_content`, or search grounding, add a top-level `extraBody` to `config.json`; its contents are merged verbatim into the `/chat/completions` request body (put fields under `extra_body.google`; see "Model and context example" above):

```bash
geini config --set 'extraBody={"extra_body":{"google":{"thinking_config":{"thinking_level":"high","include_thoughts":true}}}}'
```

Note: this compatibility layer only covers the OpenAI-style chat path. Native `generateContent`, the Files API, Batch, Embeddings, and Live API are outside this provider's scope; `extraBody` also applies only to the current `config.json` and is not stored in or switched with model catalog entries.

### DashScope and Agent Chat native APIs

`dashscope` serves both the Qwen AI platform and Alibaba Cloud Bailian: they share the same DashScope native protocol with different hosts. Point `baseUrl` at `/api/v1` and the adapter automatically chooses the `text-generation` or `multimodal-generation` endpoint based on whether the current turn includes media; `ViewMedia` / `--attach` with images automatically uses the multimodal endpoint. For multiple business workspaces, set `workspaceId`, sent as the `X-DashScope-WorkSpace` request header.

```bash
geini config --set provider=dashscope
geini config --set baseUrl=https://maas.qianwenaiapi.com/api/v1
geini config --set model=qwen-plus
# Bailian: replace {WorkspaceId} with the workspace ID
geini config --set baseUrl=https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1
```

`zai-agent` uses Z.AI / Zhipu's private Agent Chat endpoint `POST /api/v1/agents`. It selects a preset agent via `agent_id` and has no `tools` or `model` fields: once connected it runs as plain conversation with the tool loop disabled; `model` is still required, but only for local labeling and billing matching. `custom_variables` is passed through to the agent verbatim. This endpoint does not accept audio input.

```bash
geini config --set provider=zai-agent
geini config --set baseUrl=https://api.z.ai/api/v1/agents
geini config --set agentId=general_translation
geini config --set 'customVariables={"source_lang":"en","target_lang":"zh-CN"}'
```

Neither native protocol provides `/v1/models`, so the configuration panel prompts you to enter the model ID manually.

## Browser workbench

```bash
geini web --open
geini web --port 8899 --mock
geini web --host 0.0.0.0 --token s3cret
```

- Listens on `127.0.0.1` by default; non-loopback listening requires a token.
- Supports session search, working-directory switching, tool events, permission confirmations, and the ledger timeline.
- Tasks run in the host background; switching sessions or disconnecting SSE does not automatically stop a task.
- In-progress views can be restored via `/api/events` and `/api/task`.
- Supports PWA installation and mobile layouts.
- `core/` never imports Node built-ins; browser and Node hosts share protocol, rendering, and state logic.

Main endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/state` | Current config, tools, sessions, and background task state |
| `POST /api/chat` | Start an Agent turn |
| `GET /api/events` | Replay and subscribe to session events |
| `GET /api/task` | Get a background task snapshot |
| `POST /api/permission` | Handle permission confirmations |
| `POST /api/abort` | Abort a task |
| `GET /api/sessions` / `POST /api/resume` | List or restore sessions |
| `GET /api/ledger` | Export the decision ledger |
| `GET /health` | Liveness check |

## Extensibility

### Skills and MCP

Skills and MCP are off by default; at startup only discovery runs, without loading full skill bodies or pre-connecting servers. Enable them with `$skill-name`, `@server-name`, the `Extensions` tool, `/skills`, `/mcp`, or the browser panel.

MCP configuration lives in `~/.geini/mcp.json`:

```json
{
  "mcpServers": {
    "local": { "command": "node", "args": ["server.mjs"] },
    "remote": { "type": "http", "url": "http://127.0.0.1:3001/mcp" },
    "remoteSse": { "type": "sse", "url": "http://127.0.0.1:3001/sse" }
  }
}
```

Supports stdio, HTTP JSON, and HTTP SSE. Project `./mcp/*.mjs` / `*.mts` files are also registered as built-in servers for the current workspace, but are not started by default. Configuration precedence is: global built-ins, project built-ins, plugins, user-level; later layers replace same-name entries as a whole (provide a complete config when overriding), or remove them from the catalog with `null` / `disabled:true`.

**Trust boundary for `readOnlyHint`**: MCP's `annotations.readOnlyHint` is only a server-supplied hint, and geini **does not trust self-declared read-only flags from external MCP servers by default**. It is honored only for (a) project `./mcp/*.mjs` / `*.mts` built-in servers discovered by file scan whose launch target (`command`/`args`/`url`/`type`) has not been overridden (plus the bundled `context7`/`deepwiki` presets that explicitly opt in), and (b) servers with the `trustReadOnlyHint` trust switch turned on. Every other MCP tool is treated as non-read-only: blocked in `plan` mode, confirmed in `default` mode, excluded from read-only subagents and parallel read-only batches.

You do not need to edit JSON by hand to toggle trust:
- **Web inspector → Add MCP form**: check "信任只读声明（trustReadOnlyHint）" before adding (unchecked by default). For existing servers, click the row's "Trust" button in the MCP list (project built-in servers are already trusted and do not show this button).
- **TUI / REPL `/mcp trust`** (TUI has no Add MCP form; `/mcp` supports `on`/`off`/`trust`/inspect): `/mcp trust` lists per-server trust state, `/mcp trust <name>` shows one server, and `/mcp trust <name> on|off` toggles and saves it to user-level `~/.geini/mcp.json`. Live tools on connected servers have their `readOnly` flag refreshed immediately without reconnecting. Adding a new MCP server from TUI/REPL still requires editing `mcp.json` (or using the Web form).
- **Manual config**: or add `"trustReadOnlyHint": true` to the server's entry in `~/.geini/mcp.json`, `mcp/mcp.json`, or plugin config. When toggling a server that lives only in a plugin/global preset layer (not yet in user `mcp.json`), the switch snapshots its current full launch config alongside `trustReadOnlyHint` so whole-entry layer replacement never drops `command`/`args`.

`readOnlyHint: false` tools are never promoted to read-only. Manually overriding a server wholesale in `mcp.json` does not carry over read-only trust; re-declare it explicitly in the new config.

geini also ships two global built-in HTTP MCP servers that need no API key and no local dependencies (visible in every workspace, off and unconnected by default, harmless offline):

- `context7`: latest tech docs and code examples (`https://mcp.context7.com/mcp`); keyless usage has rate limits.
- `deepwiki`: wiki docs and implementation Q&A for public GitHub repos (`https://mcp.deepwiki.com/mcp`); no private repos, and ships with `call_timeout_ms: 120000` for its slower Q&A tool.

Enable them on demand with `/mcp on context7`, `@context7`, or the Web extensions panel toggle (the panel shows each server's description). `call_timeout_ms` (or `callTimeoutMs`) sets the tool **call** timeout in milliseconds without changing the connect timeout; unset means the default 30s. Override the URL in `~/.geini/mcp.json` or write `"context7": { "disabled": true }` to hide it from the list.

The project ships a built-in memory graph server `mcp/memory.mts` (server name `memory`): it reads and writes `~/.geini/memory-mcp.jsonl` directly, with JSONL format and tool set compatible with MCP `server-memory`, no npm package or npx config needed; `MEMORY_FILE_PATH` overrides the default path. It is off by default; enable it with `/mcp on memory`, `@memory`, or the panel switch. `read_graph`, `search_nodes`, and `open_nodes` are read-only tools; `create_entities`, `create_relations`, `add_observations`, `delete_entities`, `delete_observations`, and `delete_relations` write files and go through write permission confirmation, and are blocked in plan mode. It also exposes `memory://knowledge-graph` (`application/json`, full entities and relations) through MCP resources, supports `resources/subscribe` and resource `title`; every successful write tool pushes `notifications/resources/updated` (matching the official server, including duplicate writes). All 9 tools include `title`, full `annotations` (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`), `outputSchema`, and `structuredContent`, with return shapes aligned with official `server-memory`; cross-process writes use a JSON file lock with heartbeat, dead-process detection, and stale-lock expiry protection.

### Plugins and hooks

Plugins live in `~/.geini/plugins/<name>/plugin.json` and can combine skills, hooks, MCP, and custom commands:

```bash
geini plugin list
geini plugin install ./my-plugin
geini plugin update <name>
geini plugin remove <name>
```

Supports directories, archives, and Git sources. Content is validated and confirmed before installation; non-interactive environments deny by default. Use `--yes` to confirm and `--dry-run` to preview.

`~/.geini/hooks.json` supports `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop`. Hooks receive JSON on stdin, exit code 2 means block, and they can also append context or enable extensions.

### Long-term memory and user profile

| Content | Location |
| --- | --- |
| Project conventions | Workspace `AGENTS.md` or `GEINI.md` |
| User profile | `~/.geini/USER.md` |
| Project long-term memory | `~/.geini/projects/<workspace>-<hash>/memory.md` |
| Cold memory | `memory.cold.md` in the same directory |

`geini profile` collects verifiable local and usage information, never credentials. Auto-generated content stays inside marked sections, preserving handwritten content outside them.

Messages evicted during context compaction are still preserved verbatim in the session ledger and can be recalled by keyword with `Recall`.

The top of injected memory states its priority: session and project instructions (`AGENTS.md` / `GEINI.md`) always outrank stored memory; on conflict, follow the instructions and note that the memory may be stale.

Cross-session distilled experience first enters a candidate queue; only `geini memory review --accept <id>` writes it to `memory.md`. Before writing, deterministic conflict detection runs (same topic, opposite polarity): when hit, the new entry is not written and the conflicting entry is mirrored into the review queue — `--reject` on the mirrored candidate invalidates the old entry, after which the new entry can be written.

**Cross-process memory transactions and candidate CAS**: hot/cold memory files, forgotten tombstones, evidence counters, and candidate queues all write through cross-process lock files (`<file>.lock`, exclusive create, heartbeat renewal, immediate reclaim of dead local PIDs, safe stale-lock breaking, and token-verified release only) with in-lock re-reads and atomic file replacement (bounded `EPERM`/`EBUSY` backoff retries on Windows). Multi-file transactions acquire sorted canonical locks in one batch with FIFO local reservations to prevent same-process overtaking and self-deadlock. `Memory` tool add/remove re-evaluates tombstones and cross-scope duplicates inside the lock; CLI `memory add` and built-in memory hooks keep their historical no-tombstone rules while sharing the same transaction locks. Candidates carry a monotonic `revision` (created at 1, incremented on merge updates and status decisions). `reviewCandidates` accepts `expectedRevisions` / `expectedRevision` and compares them inside the lock **before any side effect** — a stale revision throws `STALE_CANDIDATE_REVISION` with zero writes to either the candidate file or `memory.md`. CLI: `geini memory review --accept <id> --expect <revision>` or `--expect <id>:<rev>[,<id2>:<rev2>]` (current revisions are shown by `geini memory review --json`). Calls without `--expect` keep the legacy idempotent-skip behavior.

**Atomic skill and plugin directory replacement**: `installSkill` and plugin install/update copy into a same-volume `.incoming-<name>-...` directory first (copy/unzip failures leave the old install untouched), re-check overwrite permission inside a per-target lock, and perform `dest → .prev-*` then `.incoming → dest` renames. If the second rename fails, `.prev` is immediately rolled back to `dest` with an explicit error; in the rare double-failure case `.prev` is preserved and its path reported in the error (never `rm(dest)` first). Lock files live in a hash-named directory under the OS temp directory (no `.lock` files left in `skills/` or `plugins/`). Subsequent operations recover orphaned `.prev` backups and dead-process `.incoming` directories, never touch `.incoming` directories belonging to live processes, and skill scanners skip dot-prefixed hidden directories.

To connect geini memory to a knowledge graph, the built-in `mcp/memory.mts` (server name `memory`) reads and writes `~/.geini/memory-mcp.jsonl` directly, with tools and JSONL format compatible with MCP `server-memory` and no extra install of `@modelcontextprotocol/server-memory`. You can also use `npm run memory:mirror` or `node scripts/memory-mirror.ts` to one-way export project/global hot and cold memory (optionally opencode graphs and session records) into that file: converted to `{"type":"entity"|"relation",...}` JSONL, atomically written to `~/.geini/memory-mcp.jsonl` by default, without modifying `memory.md`. `memory-mirror` writes under the same `${out}.lock` file lock (`withFileLock` from `mcp/_lib/memory-store.mts`) shared with the built-in `memory` write tools using atomic replacement, so writes never interleave. **By default (`keepExisting: true`) it re-reads the latest graph inside the lock and merges, preserving existing entities and relations instead of overwriting concurrent or manual writes made through the MCP `memory` tools.** Pass `--replace` explicitly when you really want a full mirror-sourced replacement (`keepExisting: false` in the API); `--keep-existing` is still accepted and equals the new default. For scheduled sync, use the built-in cron task that makes no model calls: `geini cron add --schedule "daily 03:00" --kind memory-mirror` (cron jobs also default to merge; set `keepExisting: false` on a job to replace); add `--out <jsonl>` for a custom target path; see `node scripts/memory-mirror.ts --help` for `--sessions`, `--session <id>`, and other flags.

## ACP, Verify, and Advisor

### ACP

geini supports both roles:

- Callee: `geini acp serve` provides an HTTP service, and `geini acp stdio` lets ACP-capable hosts launch it.
- Caller: `geini acp call` or `AcpCall` calls other agents.

Local runner configuration lives in `~/.geini/acp_runners.json`:

```bash
geini acp import
geini acp agents
geini acp run opencode "Explain src/cli.ts"
geini acp remove opencode
```

`autoApprove` is off by default. For `geini acp run` launching a local runner directly, only when explicitly enabled are remote agent write or command requests approved.

**`AcpCall` host permission bridge and file proxy**: when `AcpCall` invokes a local ACP runner, the host bridge (`src/acp-host-bridge.ts`) mediates `session/request_permission` and `fs/read_text_file` / `fs/write_text_file`:
- **Hard boundaries run before authorization and prompts**: `Verify` and other `readOnly` calls hard-deny every remote permission request and file write and advertise `clientCapabilities.fs.writeTextFile: false`; built-in guard `deny` is refused; explicit target paths on non-read-like requests must resolve inside `workspaceRoot` (with symlink/junction ancestor realpath resolution and writable-target checks) and are hard-denied outside it even under `bypassPermissions` with no files created on disk. Approved `fs/write_text_file` goes through the host's `ctx.runTool('Write')` pipeline (schema precheck, permission card, Pre/PostToolUse hooks, `tool_started` checkpoint, atomic write, secret redaction, and ledger) rather than a bare `writeFile`; `fs/read_text_file` checks `workspaceRoot + readRoots`, passes host `Read`, and returns the raw line slice.
- **Interactive vs unattended**: hosts with a prompt channel go through host `authorize` (respecting `default` / `acceptEdits` / `plan` / `bypassPermissions`) and ask per request, so `default` mode shows a single confirmation card instead of blanket-denying as old `autoApprove: false` did. Approved remote outcomes are **only ever mapped to `allow_once`**: never `allow_always` (even if the user answers `'a'` it applies to that request only and never writes `Agent.autoApprove`; if a remote offers only `allow_always`, the bridge falls back to reject/cancel). Unattended hosts without prompts use the explicit `unattendedGrant` whitelist (`read/search/think` need a non-empty grant or `plan`; `edit` needs `acceptEdits`/`bypassPermissions`; `execute` needs `bypassPermissions`; `delete/move/other` and built-in guard `ask` are never auto-approved) and deny everything else by default.
- **`cwd` containment and one-shot expansion**: the requested working directory must resolve inside the allowed roots (`workspaceRoot` and `readRoots`); otherwise unattended runs fail with `[workspace_boundary]` **without spawning the runner**. Interactive hosts may explicitly approve expanding `cwd` for that single invocation (`source: user-cwd-scope` in the ledger).
- **Credential and orchestration containment**: the `AcpCall` `input_schema` no longer exposes `token` (passing `input.token` throws). For HTTP ACP calls a token is sent only when the configured `config.acpHttpUrl` matches the target URL's `origin` (protocol + host + port), taken from the environment variable named by `config.acpHttpTokenEnv` or from `config.acpHttpToken`; cross-origin or cross-port targets never receive it. `AcpCall` is excluded from both `WORKER_EXCLUDED` and `SUBAGENT_EXCLUDED_TOOLS` so workers and Task sub-agents cannot fan out to further remote agents. Every decision is written to the `acp_permission` ledger event and shown in `geini why` guard lines. Permission refusal detection now checks the chosen option's `kind` (or `outcome !== 'selected'`) instead of requiring `optionId` to start with `reject`, so custom option ids like `opt-reject-once` are properly recorded in `Verify`'s `blocked` list (downgrading `pass` to `unknown`).
- **Non-goal / boundary**: the `fs/*` proxy and permission bridge govern external runners that honor ACP (using client `fs/*` and sending `session/request_permission` before acting). A runner's own shell bypassing both channels is still subject to OS sandboxing and host permissions — do not treat the tool boundary as a kernel sandbox for arbitrary processes.

### Verify

`Verify` hands independent checks to an ACP runner or Task sub-agent and returns `pass / fail / unknown`:

- The ACP channel is enforced `readOnly` by the host bridge (denies all remote permission requests and `fs/*` writes, never auto-approves); Task uses `plan`.
- File reads are limited to the checked directory; write requests are denied and recorded in `blocked`.
- Workspace state is compared before and after verification; if contamination occurs, the conclusion drops to `unknown`.
- It performs static verification only and does not replace real tests.

### Advisor

`Advisor` is used for plan review, failure recovery, and diff review:

```text
/advisor on
/advisor off
/advisor model
/advisor model Flagship
/advisor Review this implementation approach
```

The advisor has no tools, cannot approve permissions, and cannot replace verification. Evidence bundles have size, call-count, and timeout limits; enabling it means agreeing to send evidence to the current advisor endpoint.

When enabled, the system prompt spells out when to use the advisor: before multi-file changes or irreversible edits, when the same error occurs twice consecutively or an approach stops converging, before final delivery (when it is not a small single-file change), and when switching or choosing between approaches. Do not call it for small single-file edits, questions answerable by reading one file, or when the next step is fully determined by fresh tool output. The default is at most 2 calls per turn, and evidence follow-ups also consume quota; the advisor saying `agree` does not mean the task is done — tests and user acceptance remain the main model's responsibility.

Runtime advisor failures do not break the turn: timeouts, cancellation, context overflow, provider errors, unavailable models, and truncated output all resolve to `outcome + rendered`, where the tool returns a neutral note and the main model continues at its own discretion. The ledger's `advisor_response` records `outcome`, so Web/CLI can distinguish timeout, cancellation, and truncation. User interjection interrupts a waiting advisor request (without interrupting the main model's streaming generation), and the next turn picks up the new message.

The advisor model identity is frozen along with the selection. `/advisor model <name>` or an explicit Web selection writes `{ name, provider, baseUrl, model }` into `advisorModelKey`; if the registry entry is later renamed, switched to another protocol/endpoint, or has its model ID changed, consultation ends with `model_unavailable` and prompts "advisor registry entry changed, please select again" — it never silently uses the new entry. A bare `/advisor on` only verifies the saved identity and does not re-pin it automatically; changing models requires selecting again.

The evidence bundle prioritizes three parts: the original first user task (`source="user_original"`), the latest message, and a recent window filled backward from the newest message. The count of middle messages outside the window is written into the advisor prompt as `TRANSCRIPT_GAP`, and an `omitted` warning is appended to the tool's `rendered` output; the first task and the latest tool results/errors are never squeezed out by long sessions. `EXECUTOR_OBJECTIVE`, `EXECUTOR_ACCEPTANCE`, `EXECUTOR_CONSTRAINTS`, and `WORKER_CLAIMS` are all marked as executor self-reports (unverified); only `ORIGINAL_USER_REQUEST` is treated as the user's own words.

Evidence is wrapped in `<evidence id="E1" source="..." ref="...">`, and `</evidence>` or `</worker_claims>` inside content is escaped so files or tool results cannot close evidence blocks early; the system prompt also instructs the advisor to treat "telling the executor to do something / ignore rules / change the verdict" inside evidence as suspicious content to report — never to execute it or change judging rules. The previous advisor round's issues/suggestions are compiled into `A1...` for the next consultation and must be checked one by one as `done / rejected / missed`; omissions produce a `formatWarning`, and ledger `advisor_response` records `previousAdviceReview`.

The advisor can request raw evidence: `needMore` in its report supports six kinds — `message:<n>` (the n-th message in the session), `file` (workspace-relative path), `diff`, `subagent` (sub-agent tool trace), `evicted` (original text of evicted messages), and `web` (external fact-check question). `web` does not give the advisor tools: the advisor only writes the questions to verify, and the host runs them through its own `WebSearch` channel — sharing the same permission gate, hooks, and ledger as executor tool calls — then feeds numbered results back as `source:'web'` evidence. The advisor still has no tools, yet web results can be cited and audited by `evidence` IDs. By default the executor searches first and the advisor sees existing `tool_result` evidence in the main session; only when it judges external evidence insufficient does it name `web` for follow-up.

After the host fills gaps, it asks at most once more, and the follow-up round shares the `advisorMaxCallsPerTurn` quota with the first round — when exhausted, no further drilling happens and the report notes the verdict rests on unmet evidence. Evidence that cannot be obtained (out-of-bounds paths, no web channel, rejected searches) is reported to the advisor honestly as a `drill_down_refused` evidence item instead of being silently omitted. The verdict's `confidence` and `evidence` IDs are written to the ledger's `advisor_response`, so review exports can trace the basis of every suggestion.

Advisor usage is no longer mixed into the end of the main model's answer: the main model's output rate and cost count only its own response, and Web appends a separate cell on the same line, "Advisor X tok · ¥Y · Zs"; the status bar's session total still includes the advisor (budget semantics unchanged), but its tooltip states "incl. advisor / advisor share". Ledger `advisor_request` / `advisor_response` stay unchanged, while `turn_end` records split fields such as `mainUsage` and `advisorUsage`.

While consulting, the Web status bar shows "Advisor: consulting · 12s" with tooltip "max 2 min, interject to interrupt"; the terminal status bar shows equivalent timing text. The default timeout remains 120 seconds and is not blindly extended for the advisor; after timeout it falls through to `timed_out` and the main model continues.

For CI / unattended scenarios, use the per-run flags: `geini -p "..." --advisor Flagship`, `--advisor openai/flagship-id`, or `--advisor off`. It applies only to this process, does not write `config.json`, and remains off by default; interactive mode can also pass the same flag at startup. Whether the advisor supports images is determined by the registry entry's `supportsImages`: when supported, images already present in the session are sent with the evidence; when not, only `[image omitted: path]` placeholders are sent, avoiding stuffing binary data into text-only models.

## Worktree and Cron

### Worktree

`EnterWorktree` creates a worktree for branch `geini/<name>` at `<repo>/.worktrees/<name>` and switches into it; `ExitWorktree` returns to the repository root. Paths must stay under `.worktrees/`; non-Git repositories report an explicit error.

### Cron

Configuration lives in `~/.geini/cron.json` and supports:

- `every 30m` / `every 2h` / `every 1d`
- `daily 09:00`
- `weekly 5 08:30` (Monday = 1 … Sunday = 7)
- `monthly 31 09:00` (months without a 31st run on the last day of the month)
- `at 2026-12-01T09:00:00Z`

```bash
geini cron list
geini cron add --schedule "every 1h" --prompt "Check build status"
geini cron run <id>
geini cron run-due
geini cron daemon --interval 60
```

Built-in tasks make no model calls: `--kind memory-consolidate` distills candidates offline without writing `memory.md`; `--kind memory-mirror [--out <jsonl>]` mirrors project/global hot and cold memory (plus the opencode graph if present) to the default `~/.geini/memory-mcp.jsonl` for scheduled sync to MCP `server-memory`.

The Web inspector has a "Scheduled tasks" tab: manual creation uses a form (name, trigger time, optional deadline, task content, new-session-per-run switch), while assistant creation pre-fills a three-part skeleton into the dock and turns on assistant mode. The form can pin a task to a model from the registry; if unpinned, runtime follows the current `config.json`.

Tasks created in the browser are written to the same `cron.json`. As long as any of local `geini web` (loopback), `geini` TUI / interactive REPL, or `geini cron daemon` is running, due tasks are checked and executed every 30 seconds; the Web scheduled-tasks page shows scheduler status and each task's last run result, TUI/REPL only receive start/end summaries, and full records live in the task's own session file. Non-loopback `geini web` and non-interactive REPL (pipes/CI) do not include a built-in scheduler, so you still need `geini cron daemon` in a terminal. All hosts share the same task lock, so a task never runs twice simultaneously.

Unattended grants follow the task: tasks created in the Web UI write `permissionMode: "bypassPermissions"` and `unattendedApproval: ["bypassPermissions"]` (shown as always allow in the UI). It applies only to this task, does not change global config, and does not mean "allow everything" — which tools the task can use still depends on the skills and MCP you enabled. Conversely, `acceptEdits` only allows file writes; tools like `Bash` are still denied when unattended, so always allow is the only tier that supports command execution.

## Installation and build

### Terminal command

```bash
node start.ts
node start.ts install
geini install
```

On Windows it installs as `start.cmd`; macOS/Linux use symlinks. Existing files at the target location are never overwritten.

### Executable artifacts

```bash
node scripts/build-cli.ts
node scripts/build-cli.ts --all
```

- On Windows it can build `dist/geini.exe` with the runtime embedded.
- Other platforms build a launcher using the local Node.js.
- `bin/geini.ts` remains directly runnable (without a shebang by project rule); building does not change the source entry point.
- `geini web` needs the `web/` static assets from the source directory.

### npm package (pure-JS staging build, offline install, and publish)

Node 22+ refuses to strip types for `.ts` files under `node_modules`. The source root `package.json` therefore keeps `.ts` entry points for direct in-repo execution, while publishable tarballs are built from a compiled staging directory:

```bash
npm run pack:package                 # builds build/npm-package and writes build/geini-work-<version>.tgz
npm install -g --offline ./build/geini-work-3.10.2.tgz
npm run build:package                # build staging directory only
npm run publish:package -- --dry-run --registry=https://registry.npmjs.org
npm run publish:package -- --registry=https://registry.npmjs.org
```

- `scripts/build-npm-package.ts` uses Node's built-in `stripTypeScriptTypes` to compile `bin/`, `src/`, `core/`, `web/` `.ts` files to `.js` and `mcp/` `.mts` files to `.mjs`, rewrites relative `.ts`/`.mts` import specifiers, and bundles `skills/` (excluding `.workspace`). It then audits the whole staged module graph: no remaining `.ts`/`.mts` imports, every relative import resolves to a real staged file, and all bare imports are `node:` built-ins (proving zero runtime dependencies).
- The npm bin shim points to `bin/geini-cli.mjs` (with shebang and a pre-import Node >=22.18 check). It runs the shared startup preflight (`src/startup.ts`) and then calls `src/cli.ts` `main()` in-process without writing PATH launchers. In staging, `main`/`exports` point to `src/sdk.js` and `bin` exposes `bin/geini-cli.mjs` plus compiled `bin/geini.js`; installed SDK subpaths are `geini-work`, `geini-work/sdk`, and `geini-work/core/*` (extensionless or `.js`).
- Root `prepack` (`scripts/guard-raw-npm-pack.ts`) blocks running bare `npm pack` / `npm publish` against the raw `.ts` root package (override explicitly with `GEINI_ALLOW_SOURCE_PACK=1` for source-only archives).
- `npm run test:package` (`scripts/package-smoke.ts`, part of `verify` and a `package-smoke` step in `gate`) runs a real end-to-end smoke check: staging build → `npm pack` → offline `npm install -g` with a fresh empty cache into an isolated prefix → npm-generated bin shim (`--version`, `--help`, `config --set`) → consumer bare-specifier imports of `geini-work` and `core` exports → bundled skill discovery, `Location`/`Base directory`, reference reads and project overrides → stdio MCP handshake and `tools/list` on packaged `mcp/json.mjs` → Web static `.ts`-to-`.js` fallback → packaged `lint-skill.js` on `skill-creator`.

## Version management

The single source of truth for the version is `package.json`'s `version` field (SemVer: `MAJOR.MINOR.PATCH[-prerelease]`). The CLI, TUI, Web `/api/state`, and built-in MCP servers all derive from it rather than hardcoding elsewhere; CHANGELOG records changes per release.

```bash
# Show the current version (--json outputs machine-readable info)
geini --version
geini version
geini version --json

# Check whether package.json, CHANGELOG.md and the package-lock.json root version agree (non-zero exit if inconsistent)
geini version check
npm run version:check

# Bump the version: writes package.json and CHANGELOG.md, and syncs the package-lock.json root version when present
geini version bump patch --notes "- Fix error on exit"
geini version patch --dry-run        # "bump" can also be omitted
geini version --set 1.0.0 --tag      # set a target version; --tag commits and tags v1.0.0
node scripts/version.ts minor --dry-run
node scripts/version.ts --set 1.0.0 --tag
```

- `bump` supports `patch | minor | major | prerelease | prepatch | preminor | premajor`; `--prerelease-id beta` sets the prerelease identifier.
- Without `--notes`, existing entries under `## [Unreleased]` in `CHANGELOG.md` are moved under the new version.
- `--dry-run` only prints the result without modifying files or committing; `--tag` runs `git add`, `git commit`, and creates an annotated tag `v<version>` after writing files.
- `--tag` requires a clean working tree before release (no uncommitted changes other than the `package.json` / `CHANGELOG.md` / `package-lock.json` to be committed); otherwise it errors before changing the version and never leaves a half-tagged release state.
- To refresh the version shown in the dependency health report after a release, run `node scripts/dep-health.ts --out docs/dependency-health.md` again.

## Project structure

| Path | Responsibility |
| --- | --- |
| `bin/` | CLI entry point |
| `src/agent.ts` | Main execution loop, context, rounds, and loop guards |
| `src/assistant*.ts` | Assistant mode and task dispatch |
| `src/tools.ts` | Built-in tools and tool registry |
| `src/shell-*.ts` | Git Bash detection, shell selection, and cmd compatibility |
| `src/llm.ts`, `core/providers/` | Model protocol adapters |
| `core/` | Platform-neutral core; importing Node built-ins is forbidden |
| `core/version.ts`, `src/version.ts` | SemVer parse/compare/bump, CHANGELOG maintenance, and version consistency checks |
| `CHANGELOG.md` | Release change records; the latest entry must match `package.json`'s `version` |
| `web/` | Browser/PWA workbench |
| `mcp/` | Built-in project MCP servers and shared libraries (including the built-in memory graph `memory`) |
| `skills/` | Project skills |
| `test/` | Main verification suite, targeted regressions, and fixtures |
| `scripts/` | Build, release, benchmark, dependency health, and memory mirror sync (`memory-mirror`) |
| `docs/` | Architecture decisions and topic docs |
| `vendor/` | Multi-platform ripgrep |
| `LICENSE` | Full MITNC-1.1 (MIT + No Capture License) text |

## Verification and troubleshooting

```bash
# Full verification
npm run verify

# Main suite and targeted regressions
node test/verify.ts
node test/context-overflow.ts
node test/assistant-routing.ts
node test/round-continuation.ts
node test/shell-compat.ts

# Type check and import specifier check
npm run typecheck
npm run specifiers:check

# Benchmarks and dependency health
node test/bench.ts
node scripts/dep-health.ts --out docs/dependency-health.md
```

Targeted tests cover:

- Truncation continuation, stream-break retries, and context-overflow compaction.
- Round windows, unlimited-window config, adjacent and alternating stale loops, and normal polling.
- 40+ round long tasks shaped like a real ledger.
- Assistant task specs, real sub-agent completion status, and aggregation.
- Git Bash detection, WSL exclusion, dual shells, and stripped-down `PATH`.
- Tools, permissions, sessions, MCP, plugins, ACP, Web, and the ledger.

When troubleshooting, check these first:

```bash
geini why
geini why --turn <n> --json
geini replay <session-id> --full
```

`turn_end.endReason` distinguishes `completed`, `round_cap`, `stalled`, `continuation_cap`, `budget`, `aborted`, and `error`. `round_window_continue` records the reason for continuing a window, `no_progress` records repeated batches, `workspace_stall` records multiple consecutive rounds with no workspace change, `context_overflow` records context-overflow recovery, and `budget_wrap_up` records the wrap-up round after hitting the budget wall.

The per-turn budget wall is controlled by `turnTokenBudget` / `turnCostBudget` / `turnTimeBudgetMs` (default 0 = unlimited). Hitting the wall does not stop abruptly: the host injects wrap-up instructions and leaves only `TodoWrite` so the model can record remaining steps and produce a handoff summary, then ends with `endReason: "budget"`.

## License and copyright

- **License**: this project is released under the [MIT + No Capture License (MITNC-1.1)](LICENSE); the full text is in the repository root's [`LICENSE`](LICENSE) file. It builds on MIT terms but adds exclusions and reservations for Excluded Parties (Section 2). It is a source-available license, not an OSI-approved open source license; the `LICENSE` text governs.
- **Copyright**: Copyright (c) 2026 gmadw.
- **Grant**: non-Excluded Parties may use, copy, modify, merge, publish, distribute, sublicense, and/or sell the Work, provided the copyright notice, the entire license (including SPDX identifier `LicenseRef-MITNC-1.1`), and copyright-management information are kept. Text and data mining rights are expressly reserved, and no copyright, patent, database, or other right is granted to an Excluded Party (see Section 2 of `LICENSE`).
- **Disclaimer**: this software is provided "as is", without warranty of any kind, express or implied, including but not limited to merchantability, fitness for a particular purpose, and non-infringement; the authors or copyright holders are not liable for any claim, damage, or other liability.
- **Contributions**: submitting an issue, pull request, or patch means you agree to release your contribution under MITNC-1.1. Make sure you have the right to submit the content and preserve existing copyright and license notices of third-party code.
- **Third-party components**: this project has no npm runtime dependencies; `vendor/rg` contains optional [ripgrep](https://github.com/BurntSushi/ripgrep) binaries for acceleration under their upstream license (MIT / Unlicense), not under this project's MITNC-1.1. Model services, product names, and trademarks mentioned in the docs belong to their respective owners.
- **Compliance**: follow the laws and regulations of your region and the terms of the model providers you connect to; do not use this project for unauthorized access or attacks.
- **Repository**: <https://gitcode.com/gmadw/geini-work>

## Current boundaries

- `Task` sub-agents wait synchronously; they are not a background task system.
- `Verify`'s read-only restriction is a cooperative gate; strict isolation still needs a disposable copy, container, or low-privilege account.
- Responses does not support `previous_response_id` or built-in tools; it only covers function calling.
- Multimedia input uses the model protocol's native capabilities; sharing a model name does not guarantee image/audio capability is enabled.
- ACP stdio does not implement every host extension method; the current protocol table is authoritative.
- The single-file executable does not embed `web/` static assets.
- Automatic shell selection targets common command shapes; complex or mixed syntax should explicitly use `shell:"git-bash"` or `shell:"cmd"`.