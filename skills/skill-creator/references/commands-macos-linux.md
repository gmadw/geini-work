# skill-creator Commands — macOS / Linux

Platform: `Platform: darwin` or `Platform: linux` in system prompt `# Environment`. geini's `Bash` runs commands with `/bin/sh`.

Do not copy POSIX shell syntax into Windows `Bash` (see `commands-windows-powershell.md` on win32).

## File content operations (preferred)

Prefer `Read` / `Write` / `Edit` / `Glob` / `Grep` tools over `cat`, `sed`, or heredocs when authoring skill files. `Write` creates missing parent directories and expands a leading `~` to the user home directory.

## run-lint

Locate `<BASE>` first: call `Skill({ name: "skill-creator" })` (enable via `Extensions({ action: "enable", type: "skill", name: "skill-creator" })` if it is off) and read the `Base directory:` line in the output.

Run via `Bash` (no shell variables required):

```bash
node "<BASE>/scripts/lint-skill.js" "<skillDir>"
```

Replace `<BASE>` with `Base directory:` from the tool result (quotes included) and `<skillDir>` with the absolute path of the new skill directory (for example `$HOME/.geini/skills/<name>` or `<repo>/skills/<name>`). Exit code `0` means lint passed; `1` means lint failed; `2` means wrong CLI usage.

## Enable and read bundled files

1. Enable in the current session: `Extensions({ action: "enable", type: "skill", name: "<skill-name>" })` — re-scans skill directories automatically if the skill was just created on disk.
2. Later loads: `Skill({ name: "<skill-name>" })` returns `Location:`, `Base directory:`, and the body.
3. Read `references/` or `scripts/` with `Read` using paths under `Base directory:` (allowed by read-only Worker boundaries).

## Eval runs (with-skill vs baseline)

- Emit two synchronous `Task` calls in one turn (`role: "explore"`, omit `run_in_background`): both run concurrently and return their results directly in `tool_result` when finished.
- Have each subagent return its process trace and final answer as text in its final reply (do not ask subagents to write scratch files in `$TMPDIR`; subagents run with non-interactive permission answers and write calls fail in `default` mode).
- Do not poll with shell sleeps or end the turn early; synchronous `Task` results arrive in the same turn. If the user wants files saved, write them yourself with `Write` inside the workspace.
