---
name: skill-creator
description: |
  Create a new geini skill with a short eval-driven loop. Use when the user asks to
  create a skill, turn a repeated workflow into a skill, or build a new reusable procedure.
  To improve an existing skill, edit its SKILL.md directly with Edit and rerun lint instead
  of creating a duplicate. Do not use this skill merely to run a skill or list skills.
---

# Skill Creator

Turn a reusable workflow into a dense skill for geini, then verify it against a real prompt.

## Inputs to collect

Collect only the missing information:

1. **Goal**: What should the skill help the model do?
2. **Triggers**: What user phrases should activate it?
3. **Boundaries**: What nearby requests should not trigger it?
4. **Success bar**: What does one good run look like?

If the user only has a vague idea, clarify the request before continuing. Do not invent a long interview flow.

## Platform and shell facts (geini specifics)

1. Read `Platform:` and `Shell:` under `# Environment` in your system prompt (`win32`, `darwin`, or `linux`).
2. If `Platform:` is `win32`:
   - REQUIRED: read `references/commands-windows-powershell.md`.
   - geini's `Bash` tool on Windows auto-selects **Git Bash** for POSIX-style commands and **cmd.exe** for Windows syntax (`shell` parameter: `auto` / `git-bash` / `cmd`); it does **not** default to PowerShell.
   - To run PowerShell syntax, pass it explicitly via `powershell -NoProfile -Command "..."` with `shell: "cmd"` (or `pwsh` if installed).
   - Prefer `Read` / `Write` / `Edit` / `Glob` / `Grep` over shell file edits: they handle UTF-8 and paths without shell-quoting bugs.
3. If `Platform:` is `darwin` or `linux`:
   - REQUIRED: read `references/commands-macos-linux.md` (`/bin/sh` or user shell recipes).
4. `Write` automatically creates missing parent directories and expands a leading `~` to the user home directory.

Never guess shell syntax across platforms. When a command is plain `node "<script>" "<arg>"`, it works unchanged in every shell — prefer that form.

## Procedure

1. Check whether a matching skill already exists.

Call the `Extensions` tool with `{ "action": "list" }` to list the full skill catalog (shows `[on]` / `[off]` and descriptions), and check the skills block in your system prompt. To inspect a candidate's body, call `Extensions` with `{ "action": "enable", "type": "skill", "name": "<name>" }` (enables it and returns its `Location`, `Base directory`, and body), or `Skill` `{ "name": "<name>" }` if it is already enabled.

If a nearby skill already covers the use case, **do not create a duplicate**. Offer to improve the existing skill with `Edit` on its `SKILL.md`, then rerun lint. If that skill ships bundled inside geini's package `skills/` directory (may be read-only and overwritten by package updates), first copy it to `~/.geini/skills/<name>/` (or `<repo>/skills/<name>/`) and edit that override copy.

2. Determine the skill scope.

geini discovers skills in priority order: `<cwd>/skills` > `~/.geini/skills` > `~/.agents/skills` > plugin skill dirs > bundled package `skills/`. First match wins for the same skill name.

Use the three-question test to pick the location:

- **Only relevant to the current project?** → Project skill: `<repo>/skills/<skill-name>/` (`<repo>` is the workspace root `cwd`; highest priority, version-controlled with the repo).
- **Holds true across projects for this user in geini?** → User skill: `~/.geini/skills/<skill-name>/`.
- **Should also be shared with other agent harnesses that read `.agents/skills`?** → Shared user skill: `~/.agents/skills/<skill-name>/` (if `GEINI_AGENTS_HOME` is set, that home's `skills/` replaces `~/.agents/skills`).

If a `workspace_boundary` restricts writes to a project `workspaceRoot` (for example inside assistant Worker sessions), use `<repo>/skills/<skill-name>/` inside that workspace rather than failing on user-home paths.

3. Capture the reusable workflow and check preconditions.

- Prefer the just-finished conversation or user-provided workflow doc.
- Condense it into the minimum procedure another model needs.
- If the trigger, inputs, outputs, or permissions are not stated, call `AskUserQuestion` before writing; do not invent them and do not ask what the conversation already states.
- Creating files and running lint requires non-plan mode. If the session is in `plan` mode (`Write` and non-readonly `Bash` are hard-blocked), ask the user to switch out of plan mode first.

4. Design the skill around progressive disclosure.

- Put trigger/boundary information in frontmatter `description`, not in a `When to use` section.
- Keep `SKILL.md` focused on execution rules: procedure, output contract, failure handling.
- Move bulky background, schemas, or variants into `references/` and link them from `SKILL.md`.
- Add `scripts/` only for deterministic local work (see `references/when-to-bundle-scripts.md`).

5. Draft `SKILL.md` with high information density.

Follow `references/skill-template.md`, `references/description-rubric.md`, and `references/anti-patterns.md`:
- Body sections short and imperative; no README-style teaching or API tours; at most 1–2 canonical examples.
- Only geini tools and parameters that actually exist: `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`, `Skill`, `Extensions`, `AskUserQuestion`, `Task` (`description` + `prompt` + optional `role`), `TaskManage`, `Wait`, `Memory`.
- **Windows adaptation**: if the skill contains shell commands or script invocations, add a `## Windows (win32) platform notes` section explaining how `Bash` behaves on Windows (Git Bash / cmd.exe selection, `shell` parameter, explicit `powershell -NoProfile -Command` when PowerShell is required, or `py`/`python` instead of `python3`). Pure-procedure skills with no shell commands can skip this.

Write with `Write` using an absolute path (or `~/.geini/skills/...`) into `<skill-root>/SKILL.md`. Optional structure (only when needed):

```
<skill-root>/
├── SKILL.md
├── scripts/        # deterministic local Node.js scripts only
└── references/     # bulk material the main file should not inline
```

Do not create `README.md`, `CHANGELOG.md`, `INSTALLATION.md`, `install.sh`, `.env`, `.env.example`, `.gitignore`, or `evals/` inside the skill directory (`lint-skill.js` rejects human-doc files).

6. Lint before enable and eval.

Locate this creator's own directory: call `Skill` `{ "name": "skill-creator" }` (if it returns Unknown skill because it is off by default, enable it via `Extensions` `{ "action": "enable", "type": "skill", "name": "skill-creator" }` first). Read the `Base directory:` line from its output — call that absolute path `<BASE>`.

Run lint through `Bash` (one plain command, no shell variables, works on every shell):

```text
node "<BASE>/scripts/lint-skill.js" "<skillDir>"
```

Replace `<skillDir>` with the absolute path of the new skill directory. Lint checks frontmatter, kebab-case `name` equal to the directory name, trigger phrase in `description`, body ≤ 500 lines, forbidden files, existing `references/*.md` links, and foreign-harness tool/placeholder patterns. Do not move on until it exits 0 (approve the `Bash` permission prompt if asked).

After lint passes, enable the new skill in this session with `Extensions` `{ "action": "enable", "type": "skill", "name": "<skill-name>" }`. geini re-scans skill directories on enable when a skill is not in its cached catalog yet, so a freshly written skill can be enabled without restarting. After enabling, `Skill` loads it by name and `Read` / `Grep` / `Glob` can read files under its returned `Base directory` (skill directories are read-only to boundary-restricted Workers, never writable). In later sessions users can also turn it on with `/skills on <name>`.

7. Eval against a real user prompt.

Eval compares "with-skill" vs "baseline" on one genuine prompt `<EVAL_PROMPT>` that should trigger the skill.

Use two synchronous `Task` calls in the **same turn** so they run in parallel and both results come back directly in their `tool_result`s (omit `run_in_background`; do not end the turn to wait for background notices). Use `role: "explore"` and have subagents return their trace and answer in their final reply text rather than writing files:

- Why `role: "explore"` + return-in-reply: subagents cannot ask the user for permission (`ask` answers no). In `default` mode a subagent's `Write` or non-readonly `Bash` would fail with Permission denied, and `explore` gives read-only tools in `plan` mode where `Read`/`Grep` run without prompts. Returning text in the final reply works in every permission mode.

Call 1 (with-skill) — point `Read` at the exact `SKILL.md` path you just wrote, so the eval tests this exact file even if a higher-priority project skill has the same name:

```json
{
  "description": "eval-<skill-name>-with-skill",
  "role": "explore",
  "prompt": "先用 Read 读取技能文件 <absolute-path-to-new-SKILL.md>（并按其中说明用 Read 读取它引用的 references/ 文件），严格按该技能处理任务：\n<EVAL_PROMPT>\n要求：只做只读操作，不要 Write/Edit 文件。在最终回复里完整给出：1) 你实际执行的关键步骤与顺序；2) 最终交付结果全文。"
}
```

Call 2 (baseline) — explicitly forbid loading the skill (the child shares the session runtime, where the skill may now be enabled):

```json
{
  "description": "eval-<skill-name>-baseline",
  "role": "explore",
  "prompt": "不要调用 Skill 或 Extensions 工具加载技能，也不要读取 <skillDir> 目录下的任何文件。仅凭你自己的通用能力处理任务：\n<EVAL_PROMPT>\n要求：只做只读操作，不要 Write/Edit 文件。在最终回复里完整给出：1) 你实际执行的关键步骤与顺序；2) 最终交付结果全文。"
}
```

When both `Task` results return, compare them yourself and write the verdict covering all 5 points:

1. **Is with-skill actually better?** — explicit verdict: yes / no / mixed.
2. **If better, where?** — concrete to a procedure step or output-contract difference.
3. **If not better or worse, why?** — unnecessary steps, overfit to a fixed format, or over-constraining judgment?
4. **Improvement suggestions** — 3–5 concrete changes to `SKILL.md` or `references/`.
5. **Should a script be bundled?** — look for repeated deterministic steps in the producer's trace, and sanity-check output/process length (with-skill should not be 2x longer without a quality gain).

Only if the user asks to keep the evaluation as files, write the two outputs and verdict yourself with `Write` into a workspace directory (never ask the eval subagents to write them).

8. Iterate only if eval exposes a real weakness.

Improve the skill with `Edit`, re-run lint, and repeat the eval pair. Stop when any of these is true:
- the user is satisfied
- the skill clearly beats or matches baseline without major regressions
- two rounds in a row produce no meaningful gain

## Output contract

Deliver:
- a skill under the chosen scope directory (project `skills/` / `~/.geini/skills` / `~/.agents/skills`)
- a passing lint result and the skill enabled for the current session
- at least one evaluation round where the skill is not worse than baseline

## Failure handling

- If lint keeps failing, rewrite the skill more simply instead of padding it.
- If eval says the skill is worse than baseline, check description quality, body bloat, over-strict procedure, or whether the skill should exist at all.
- If a subagent fails on permissions, confirm it was told not to write files and to return its answer as text.
- If the user cancels the idea, remove the unfinished skill directory instead of keeping a half-product.

## Examples

**Input**: "I just figured out how to check someone's availability in Feishu Calendar. Turn this into a skill."

**Good path**:
1. Call `Extensions` `{ "action": "list" }` to check for an existing calendar or availability skill.
2. Pick scope: cross-project personal workflow → `~/.geini/skills/calendar-availability/` (or `<repo>/skills/calendar-availability/` if project-specific).
3. Draft a concise `SKILL.md`, lint it, enable it with `Extensions`, run the two synchronous `Task` eval calls in one turn, compare, and summarize.

**Bad path**: immediately create a brand-new skill without checking overlap, or hand-edit files inside an npm-installed package `skills/` directory that a reinstall will overwrite.

## Additional resources

- `references/commands-macos-linux.md` - macOS / Linux shell recipes and lint command
- `references/commands-windows-powershell.md` - Windows Bash / cmd / PowerShell rules and lint command
- `references/skill-template.md` - section skeleton
- `references/description-rubric.md` - description guidance
- `references/anti-patterns.md` - common failure modes
- `references/when-to-bundle-scripts.md` - script vs Task subagent vs direct procedure
- `scripts/lint-skill.js` - deterministic validation (run with `node "<BASE>/scripts/lint-skill.js" "<skillDir>"`)
