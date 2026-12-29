// 杠杆 worker 的真实外部评分与 git 基线辅助：
// 所有 taskSuccess 判定都来自子进程退出码（隐藏 grader、工作区测试、git apply），不读模型自报、不做字符串包含猜答案。
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { EXTERNAL_GRADER_SOURCE } from './lever-fixtures.ts'

type ChildResult = { code: number; ok: boolean; stdout: string; stderr: string; error: string }

function runChild(file: string, args: string[], { cwd, timeoutMs = 60_000 }: { cwd?: string; timeoutMs?: number } = {}): Promise<ChildResult> {
  return new Promise(resolve => {
    const child = execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : (error ? 1 : 0)
      resolve({
        code,
        ok: !error && code === 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        error: error ? String(error.message ?? error) : '',
      })
    })
    child.on?.('error', () => {})
  })
}

export async function gitBaseline(cwd: string, runGit: (cwd: string, args: string[]) => Promise<any>) {
  const steps = [
    ['init', '-q'],
    ['config', 'user.name', 'geini lever ab'],
    ['config', 'user.email', 'lever-ab@localhost'],
    ['add', '-A'],
    ['commit', '-q', '--no-gpg-sign', '-m', 'fixture baseline'],
  ]
  for (const args of steps) await runGit(cwd, args)
  const status = await runGit(cwd, ['status', '--porcelain=v1', '--untracked-files=all'])
  return String(typeof status === 'string' ? status : status?.stdout ?? status?.text ?? '').trim()
}

export async function writeExternalGrader(runRoot: string) {
  const graderPath = path.join(runRoot, 'external-grader.mjs')
  await writeFile(graderPath, EXTERNAL_GRADER_SOURCE, 'utf8')
  return graderPath
}

const tail = (value: any, length = 1200) => String(value ?? '').slice(-length)

export async function runExternalGrade({ graderPath, targetDir, grade }: any) {
  const result = await runChild(process.execPath, [
    graderPath,
    '--target', targetDir,
    '--mode', grade?.mode ?? 'calc',
    '--token', String(grade?.token ?? ''),
    '--probe', grade?.probe ? '1' : '0',
  ], { cwd: targetDir })
  return {
    ok: result.ok,
    exitCode: result.code,
    output: tail(`${result.stdout}\n${result.stderr}`.trim(), 800),
  }
}

export async function runWorkspaceVerify(targetDir: string) {
  const result = await runChild(process.execPath, ['--test', 'verify.mjs'], { cwd: targetDir })
  return { ok: result.ok, exitCode: result.code, tail: tail(result.stdout || result.stderr, 600) }
}

async function readHandoffPatch(handoff: any): Promise<string> {
  if (!handoff) return ''
  if (typeof handoff.patchText === 'string' && handoff.patchText.trim()) return handoff.patchText
  const candidates = [handoff.patchPath]
  if (handoff.handoffPath) {
    try {
      const raw = JSON.parse(await readFile(handoff.handoffPath, 'utf8'))
      if (raw?.patchPath) candidates.push(raw.patchPath)
    } catch {
      // handoff.json 不存在或不可读时继续按已拿到的 patchPath 尝试。
    }
  }
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      const text = await readFile(String(candidate), 'utf8')
      if (text.trim()) return text
    } catch {
      // 候选路径不存在则尝试下一个候选。
    }
  }
  return ''
}

// Best-of-N（worktreeAutoMerge=false）不会自动合并分支：把真实获胜/执行候选的 patch 应用到干净基线副本上，
// 再在副本上跑同一个外部隐藏 grader 与工作区测试，两臂使用完全相同的评分路径。
export async function gradeCandidatePatch({ runRoot, baselineFiles, handoff, graderPath, grade }: any) {
  const patchText = await readHandoffPatch(handoff)
  const gradeDir = path.join(runRoot, 'grade-patch-workspace')
  await mkdir(gradeDir, { recursive: true })
  for (const [name, body] of Object.entries(baselineFiles ?? {})) {
    if (name === '.gitignore') continue
    const target = path.join(gradeDir, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, String(body), 'utf8')
  }
  if (!patchText.trim()) {
    return { ok: false, patchBytes: 0, reason: '候选未产生非空补丁（patch.diff 为空或缺失）' }
  }
  const patchFile = path.join(runRoot, 'candidate-winner.diff')
  await writeFile(patchFile, patchText, 'utf8')
  const applied = await runChild('git', ['apply', '--whitespace=nowarn', patchFile], { cwd: gradeDir })
  if (!applied.ok) {
    return { ok: false, patchBytes: Buffer.byteLength(patchText, 'utf8'), reason: `git apply 失败：${tail(applied.stderr, 500)}` }
  }
  const graded = await runExternalGrade({ graderPath, targetDir: gradeDir, grade })
  return { ...graded, patchBytes: Buffer.byteLength(patchText, 'utf8'), applied: true, gradedDir: gradeDir }
}

export async function writeJsonAtomicish(filePath: string, payload: any) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
}
