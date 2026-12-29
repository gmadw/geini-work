# skill-creator Commands — Windows (win32)

Platform: `Platform: win32` in system prompt `# Environment`.

## How geini runs Bash on Windows

- geini's `Bash` tool (`input: { command, shell?, timeout? }`) on Windows auto-detects **Git Bash** for POSIX-style commands and **cmd.exe** for Windows-style commands.
- Optional `shell` parameter values: `auto` (default), `git-bash`, `cmd`. If Git Bash is not installed, `shell: "git-bash"` throws a clear error — use `shell: "cmd"` or pure `node` commands instead.
- PowerShell is **not** the default shell of `Bash` on Windows. To run PowerShell, call it explicitly from cmd:
  - `Bash({ command: 'powershell -NoProfile -Command "Get-ChildItem -Force"', shell: 'cmd' })`
  - If PowerShell 7 is installed, `pwsh -NoProfile -Command "..."` also works.
- Do not mix cmd syntax (`2>nul`, `%VAR%`, `&&` quirks) with Git Bash syntax (`/tmp/...`, `$VAR`, `mkdir -p`) in the same command.

## File content operations (preferred)

Prefer `Read` / `Write` / `Edit` / `Glob` / `Grep` tools for reading and writing skill files. They handle UTF-8 reliably and avoid ANSI/GBK code-page corruption and shell quoting issues. `Write` creates missing parent directories and expands a leading `~` to the user home directory (for example `~/.geini/skills/<name>/SKILL.md`).

When you must read PowerShell output containing non-ASCII text, prefer writing results to a file with `Write` or setting `-Encoding UTF8` inside the explicit `powershell -NoProfile -Command` script.

## run-lint

Locate `<BASE>` first: call `Skill({ name: "skill-creator" })` (enable via `Extensions({ action: "enable", type: "skill", name: "skill-creator" })` if it is off) and read the `Base directory:` line in the output.

Run this single command via `Bash` — it needs no shell variables and runs identically in cmd.exe, Git Bash, and PowerShell:

```text
node "<BASE>/scripts/lint-skill.js" "<skillDir>"
```

Replace `<BASE>` with `Base directory:` from the tool result (quotes included) and `<skillDir>` with the absolute path of the skill directory you just wrote (no trailing backslash needed). Exit code `0` means lint passed; `1` means lint failed; `2` means wrong CLI usage.

## Enable and read bundled files

1. Enable the new skill in the current session: `Extensions({ action: "enable", type: "skill", name: "<skill-name>" })` — geini re-scans skill directories on cache miss, so a just-written skill works without restarting.
2. Later loads: `Skill({ name: "<skill-name>" })` returns `Location:` (absolute path of `SKILL.md`), `Base directory:` (skill directory), and the body.
3. To read `references/` or `scripts/` of any skill, use `Read` with the absolute path built from `Base directory:` — no shell commands required.

## Eval runs (with-skill vs baseline)

- Do **not** use `/tmp` or PowerShell scratch variables in `Bash`.
- Do **not** ask eval `Task` subagents to write output files (subagents cannot approve write permissions in `default` mode and fail with Permission denied).
- Emit two synchronous `Task` calls in one turn (`role: "explore"`, omit `run_in_background`); both return their process trace and final answer as text directly in `tool_result`. If the user wants saved eval artifacts, write them yourself afterwards with `Write` inside the workspace.

## Safety notes

- Avoid `Remove-Item` cleanups; keep temporary leftovers in the workspace or user TEMP and let the user decide.
- Use `py` or `python` for Python scripts on Windows; `python3` is usually not on PATH. For bundled scripts in this creator prefer Node.js (`node ...`), which matches geini's Node runtime.
