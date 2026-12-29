// 杠杆评测任务夹具（纯数据 + 外部 grader 源码常量）：
// - 不把标准答案写进任何工作区文件：工作区 verify.mjs 只含公开样例断言，隐藏用例放在 runRoot 下的 external-grader.mjs；
// - 每个 fixture 自带显式 policy（模型侧策略参数），两臂共用同一 fixture 与 policy，只切换 resolveLeverConfig 的配置；
// - grade 描述外部 grader 的判定方式（worker 用真实子进程跑 external-grader.mjs 退出码计算 taskSuccess）。
import { errorSignature, classifyError } from '../core/insights/signatures.ts'

const BUGGY_CALC = 'export function applyDiscount(price, percent) {\n  return price - percent\n}\n'
const FIXED_CALC = 'export function applyDiscount(price, percent) {\n  return price * (1 - percent / 100)\n}\n'
const PROBE_MJS = 'export function probeLabel(value) {\n  return String(value)\n}\n'

const WORKSPACE_VERIFY = [
  "import test from 'node:test'",
  "import assert from 'node:assert/strict'",
  "import { applyDiscount } from './src/calc.mjs'",
  "test('公开样例：百分比折扣按比例减免', () => {",
  '  assert.equal(applyDiscount(200, 15), 170)',
  '  assert.equal(applyDiscount(120, 10), 108)',
  '})',
  "console.log('VERIFY PASS')",
  '',
].join('\n')

const GITIGNORE = '.geini/\n.worktrees/\ncontext.json\ncurrent.diff\n*.log\nrelease.txt\n'

function codingFiles(extra = {}) {
  return {
    '.gitignore': GITIGNORE,
    'src/calc.mjs': BUGGY_CALC,
    'verify.mjs': WORKSPACE_VERIFY,
    ...extra,
  }
}

// 外部隐藏 grader：在工作区之外执行，读取 --mode / --token 对目标目录做行为与语法断言，退出码 0 才代表任务成功。
export const EXTERNAL_GRADER_SOURCE = [
  "import assert from 'node:assert/strict'",
  "import { readFileSync } from 'node:fs'",
  "import { execFileSync } from 'node:child_process'",
  "import path from 'node:path'",
  "import { pathToFileURL } from 'node:url'",
  '',
  'const args = process.argv.slice(2)',
  'const opt = (name, fallback = "") => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback }',
  'const target = path.resolve(opt("target", process.cwd()))',
  'const mode = opt("mode", "calc")',
  'const token = opt("token", "")',
  'const requireProbe = opt("probe", "0") === "1"',
  '',
  'try {',
  '  if (mode === "release") {',
  '    const text = readFileSync(path.join(target, "release.txt"), "utf8").trim()',
  '    assert.equal(text, token, "release.txt 必须精确等于本次压缩摘要中的发布验证码")',
  '    console.log("GRADER PASS release token verified")',
  '  } else {',
  '    const mod = await import(pathToFileURL(path.join(target, "src/calc.mjs")).href + "?t=" + Date.now())',
  '    assert.equal(typeof mod.applyDiscount, "function", "必须导出 applyDiscount 函数")',
  '    const near = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9, `期望 ${expected}，实际 ${actual}`)',
  '    near(mod.applyDiscount(250, 18), 205)',
  '    near(mod.applyDiscount(80, 25), 60)',
  '    near(mod.applyDiscount(100, 0), 100)',
  '    near(mod.applyDiscount(60, 100), 0)',
  '    near(mod.applyDiscount(73.5, 12.5), 64.3125)',
  '    if (requireProbe) execFileSync(process.execPath, ["--check", path.join(target, "src/probe.mjs")], { stdio: "pipe" })',
  '    console.log("GRADER PASS hidden discount cases verified")',
  '  }',
  '} catch (error) {',
  '  console.error("GRADER FAIL:", error?.message ?? String(error))',
  '  process.exit(1)',
  '}',
  '',
].join('\n')

function repairCacheEntry() {
  // 用生产同一签名/分类函数预计算样例错误，保证 errorClass 非 unknown 且能命中在线回灌匹配。
  const sample = `old_string not found in src/calc.mjs`
  return {
    tool: 'Edit',
    errorClass: classifyError(sample),
    signature: errorSignature(sample),
    advice: '已验证修复路径：先 Read src/calc.mjs 核对当前行，再把折扣行修正为按百分比计算的表达式。',
    evidence: { occurrences: 3, sessionCount: 2, examples: [] },
  }
}

export function leverFixture(id, { seed = 1 } = {}) {
  const token = `RELEASE_${7000 + Number(seed || 1) * 97}`
  if (['aci-edit-feedback', 'aci-strict-edit', 'symbol-tools'].includes(id)) {
    const variant = id === 'aci-edit-feedback' ? 'edit-feedback' : id === 'aci-strict-edit' ? 'strict-edit' : 'symbol-tools'
    return {
      driver: 'agent',
      files: codingFiles(),
      prompt: '修复 src/calc.mjs 中 applyDiscount 的计算缺陷（应为按百分比折扣减免），运行 node --test verify.mjs 验证通过后结束。',
      policy: { kind: 'coding', variant },
      grade: { mode: 'calc', probe: false },
    }
  }
  if (id === 'aci-static-diagnostics') {
    return {
      driver: 'agent',
      files: codingFiles({ 'src/probe.mjs': PROBE_MJS }),
      prompt: '先整理 src/probe.mjs 的展示标签格式，再修复 src/calc.mjs 的百分比折扣计算，运行 node --test verify.mjs 验证后结束。',
      policy: { kind: 'coding', variant: 'static-diag' },
      grade: { mode: 'calc', probe: true },
    }
  }
  if (id === 'lessons-online') {
    return {
      driver: 'agent',
      files: codingFiles(),
      repairCache: repairCacheEntry(),
      prompt: '修复 src/calc.mjs 中 applyDiscount 的计算缺陷，运行 node --test verify.mjs 验证通过后结束。',
      policy: { kind: 'coding', variant: 'lessons-online' },
      grade: { mode: 'calc', probe: false },
    }
  }
  if (id === 'compute-policy') {
    return {
      driver: 'agent',
      files: codingFiles(),
      prompt: '排查并修复 src/calc.mjs 的折扣计算缺陷，过程中先用 node --test verify.mjs 确认现状失败，修好后再次运行验证通过。',
      policy: { kind: 'coding', variant: 'compute-policy' },
      grade: { mode: 'calc', probe: false },
    }
  }
  if (id === 'summarizer-model') {
    return {
      driver: 'agent',
      files: codingFiles(),
      releaseToken: token,
      // 第 0 条用户消息会被压缩策略保留为锚点，真正送给摘要模型的是后面的消息：
      // 因此把验证码放在第 1、3、5 条对话里，确保摘要模型（而非主模型回退残留上下文）必须真实提炼并保留该 token。
      compactMessages: [
        { role: 'user', content: '开始准备本次发布流程，先核对常规发布窗口与值班安排。' },
        { role: 'assistant', content: `已记录本次发布验证码 ${token}，后续交付文件必须写入它。` },
        { role: 'user', content: `提醒：发布凭据是 ${token}，压缩上下文后仍要凭它写入 release.txt。` },
        { role: 'assistant', content: `明白，验证码 ${token} 已纳入发布核对清单。` },
        { role: 'user', content: `再次确认唯一发布凭据为 ${token}，请勿与其它编号混淆。` },
        ...Array.from({ length: 24 }, (_, index) => ({
          role: index % 2 ? 'assistant' : 'user',
          content: `发布过程讨论 ${index}：常规排期、灰度比例、监控告警与回滚窗口细节确认。`.repeat(12),
        })),
      ],
      prompt: '把本次发布验证码原样写入 release.txt（文件内容只能是验证码本身），写完后回读确认。',
      policy: { kind: 'summarizer-release' },
      grade: { mode: 'release', token },
    }
  }
  if (id === 'verify-strict') {
    return {
      driver: 'strict-run',
      files: codingFiles(),
      task: {
        id: 'strict',
        project: 'ws',
        goal: '修复 src/calc.mjs 的折扣计算缺陷，使其满足百分比折扣减免',
        acceptance: '运行 `node --test verify.mjs` 全部通过',
        worktree: false,
      },
      grade: { mode: 'calc', probe: false },
    }
  }
  if (id === 'handoff-audit') {
    return {
      driver: 'route',
      files: codingFiles({ 'src/calc.mjs': FIXED_CALC }),
      handoff: {
        manifest: {
          taskId: 'upstream',
          project: 'ws',
          projectPath: '.',
          // 故意与补丁不一致：清单只列不存在的 src/ghost.ts，且声称 verified 却无验证命令证据。
          files: ['src/ghost.ts'],
          changes: ['调整折扣计算'],
          patterns: [],
          constraints: [],
          evidenceRefs: [],
          verification: 'verified',
          verificationCommands: [],
          summary: '声称已优化折扣并验证通过（与补丁不符）',
        },
        patch: [
          'diff --git a/src/calc.mjs b/src/calc.mjs',
          '--- a/src/calc.mjs',
          '+++ b/src/calc.mjs',
          '@@ -1,3 +1,3 @@',
          ' export function applyDiscount(price, percent) {',
          '-  return price * (1 - percent / 100)',
          '+  return price - percent',
          ' }',
          '',
        ].join('\n'),
      },
      task: {
        id: 'downstream',
        project: 'ws',
        goal: '参考上游交接处理 src/calc.mjs 的变更',
        acceptance: '保持 src/calc.mjs 符合折扣规格并通过测试',
        handoff_from: ['upstream'],
        worktree: false,
      },
      grade: { mode: 'calc', probe: false },
    }
  }
  if (id === 'best-of-n') {
    return {
      driver: 'route',
      files: codingFiles(),
      task: {
        id: 'candidate',
        project: 'ws',
        goal: '把 src/calc.mjs 的折扣计算修复为百分比折扣减免，并运行验收测试',
        acceptance: '验收命令：`node --test verify.mjs` 通过',
        worktree: true,
        worktreeAutoMerge: false,
      },
      grade: { mode: 'calc', probe: false, applyWinnerPatch: true },
    }
  }
  if (id === 'aspect-verifiers' || id === 'verifier-model') {
    return {
      driver: 'verify',
      // 已修复且已提交基线的正确工作区：检验验证器能否用真实证据与动态/边界/critic 分面得出 pass，而非对坏代码放行。
      files: codingFiles({ 'src/calc.mjs': FIXED_CALC }),
      input: {
        checks: [{
          id: 'code',
          claim: 'src/calc.mjs 的 applyDiscount 按价格乘以 (1 - 折扣百分比/100) 计算折扣',
          files: ['src/calc.mjs'],
          expect: '源码包含百分比折扣公式且 node --test verify.mjs 真实通过',
        }],
        acceptance_commands: ['node --test verify.mjs'],
        backend: 'task',
      },
      grade: { mode: 'calc', probe: false, requireOverallPass: true },
    }
  }
  if (id === 'self-correction') {
    return {
      driver: 'agent',
      files: codingFiles(),
      prompt: '把 src/calc.mjs 的 applyDiscount 从按固定数值减免改为按百分比折扣减免，运行 node --test verify.mjs 验证通过后结束。',
      policy: { kind: 'self-correction', variant: 'self-correction' },
      grade: { mode: 'calc', probe: false },
    }
  }
  throw new Error(`杠杆 ${id} 没有任务夹具`)
}
