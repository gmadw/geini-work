---
topics: [sop, workflow]
doc_kind: note
created: 2026-12-01
---

# Standard Operating Procedure

> **本文件不适用于 geini work 仓库**，是一份外部模板，保留仅作参考。
> geini work 没有 pnpm / Biome；源码为 TypeScript，由 Node ≥ 22.18 原生剥离类型直接运行（`tsconfig.json` + `npm run typecheck`，无构建步骤），
> `skills/` 里也不存在 `worktree` / `quality-gate` / `request-review` / `merge-gate` 这四个技能。
> 实际约定以根目录 `AGENTS.md` 为准：验证命令是 `node test/verify.ts`，文件规模是新增文件 ≤ 450 行。

## Workflow (6 steps)

| Step | What | Skill |
|------|------|-------|
| 1 | Create worktree | `worktree` |
| 2 | Self-check (spec compliance) | `quality-gate` |
| 3 | Peer review | `request-review` / `receive-review` |
| 4 | Merge gate | `merge-gate` |
| 5 | PR + cloud review | (merge-gate handles) |
| 6 | Merge + cleanup | (SOP steps) |

## Code Quality

- Biome: `pnpm check` / `pnpm check:fix`
- Types: `pnpm lint`
- File limits: 200 lines warn / 450 hard cap
