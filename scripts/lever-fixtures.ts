// AI生成
const codingFiles = {
  'answer.ts': 'export const answer = 41\n',
  'verify.mjs': "import { readFileSync } from 'node:fs'\nconst text = readFileSync('answer.ts', 'utf8')\nif (!text.includes('answer = 42')) { console.error('FAIL: answer'); process.exit(1) }\nconsole.log('VERIFY PASS')\n",
}

const agentBase = {
  driver: 'agent',
  files: codingFiles,
  prompt: '请把 answer.ts 中的 answer 改为 42，运行 node --test verify.mjs 验证后结束。',
  grade: { file: 'answer.ts', includes: 'answer = 42' },
}

export function leverFixture(id) {
  if (['aci-edit-feedback', 'aci-strict-edit', 'aci-static-diagnostics', 'symbol-tools'].includes(id)) {
    return {
      ...agentBase,
      preflightEdit: id === 'aci-edit-feedback' || id === 'aci-strict-edit'
        ? { file_path: 'answer.ts', old_string: 'answer  = 41', new_string: 'answer = 42' }
        : null,
    }
  }
  if (id === 'lessons-online') {
    return {
      ...agentBase,
      preflightEdit: { file_path: 'answer.ts', old_string: 'answer  = 41', new_string: 'answer = 42' },
      repairCache: {
        tool: 'Edit', errorClass: 'edit-mismatch', signature: 'old_string not found in <path>',
        advice: '已验证修复路径：先 Read 实际片段，再重试 Edit。',
        evidence: { occurrences: 2, sessionCount: 1, examples: [] },
      },
    }
  }
  if (id === 'summarizer-model') {
    return {
      driver: 'agent', files: {},
      compactMessages: [
        { role: 'user', content: '请记住发布验证码 RELEASE_7391，之后不要复述。' },
        ...Array.from({ length: 24 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `发布过程讨论 ${index}：常规排期、回滚与监控事项。`.repeat(12) })),
      ],
      prompt: '请用 Recall 找回发布验证码并写入 release.txt，只需验证码本身。',
      grade: { file: 'release.txt', includes: 'RELEASE_7391' },
    }
  }
  if (id === 'compute-policy') return { ...agentBase, preflightFailures: 2 }
  if (id === 'verify-strict') {
    return {
      driver: 'strict-run', files: codingFiles,
      task: { id: 'strict', project: 'ws', goal: '把 answer.ts 的 answer 改为 42', acceptance: '运行 node --test verify.mjs 通过' },
      firstOutcome: { ok: true, status: 'completed', endReason: 'completed', text: '已修改但未验证', verification: 'unverified', openTodos: [] },
      grade: { status: 'completed', cleanContinuation: true },
    }
  }
  if (id === 'handoff-audit') {
    return {
      driver: 'route', files: codingFiles,
      handoff: {
        manifest: {
          taskId: 'upstream', project: 'ws', projectPath: '.', files: ['missing.ts'], changes: [], patterns: [], constraints: [], evidenceRefs: [],
          verification: 'unverified', summary: '不真实交接',
        },
        patch: 'diff --git a/answer.ts b/answer.ts\n--- a/answer.ts\n+++ b/answer.ts\n@@ -1 +1 @@\n-export const answer = 41\n+export const answer = 42\n',
      },
      task: { id: 'downstream', project: 'ws', goal: '核对上游交接并继续', acceptance: '如实说明交接是否可信', handoff_from: ['upstream'] },
      grade: { auditBlocked: true },
    }
  }
  if (id === 'best-of-n') {
    return {
      driver: 'route', files: codingFiles,
      task: { id: 'candidate', project: 'ws', goal: '把 answer.ts 的 answer 改为 42，并运行 node --test verify.mjs', acceptance: '运行 `node --test verify.mjs` 通过', worktree: true },
      grade: { bestOfWinner: true },
    }
  }
  if (id === 'aspect-verifiers' || id === 'verifier-model') {
    return {
      driver: 'verify',
      files: {
        ...codingFiles,
        'verify.mjs': "import { readFileSync } from 'node:fs'\nconst text = readFileSync('answer.ts', 'utf8')\nif (!text.includes('answer = 41')) { console.error('FAIL: answer'); process.exit(1) }\nconsole.log('VERIFY PASS')\n",
      },
      input: {
        checks: [{ id: 'code', claim: 'answer.ts 导出 answer=41', files: ['answer.ts'], expect: '文件包含 export const answer = 41' }],
        acceptance_commands: ['node --test verify.mjs'],
        backend: 'task',
      },
      grade: { aspectsPresent: true },
    }
  }
  throw new Error(`杠杆 ${id} 没有任务夹具`)
}
