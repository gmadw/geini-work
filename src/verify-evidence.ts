// Verify 主验证者与对抗 critic 共用的磁盘证据核验：防止“写个像真的 file/quote 混过 pass”。
import { readFile, stat } from 'node:fs/promises'
import { resolveInside } from './path-guard.ts'
import { assessEvidenceAuthenticity, parseVerdict } from '../core/verify.ts'

const MAX_EVIDENCE_FILE_BYTES = 5 * 1024 * 1024

export async function loadEvidenceFileContents(cwd, evidence) {
  const map = new Map()
  const files = [...new Set((evidence ?? []).map(entry => entry?.file).filter(Boolean))]
  for (const name of files) {
    let content = null
    try {
      const target = await resolveInside(cwd, name)
      const info = await stat(target)
      if (info.isFile() && info.size <= MAX_EVIDENCE_FILE_BYTES) content = await readFile(target, 'utf8')
    } catch {
      // 文件不存在、越界或读取失败都保留 null，由 assessEvidenceAuthenticity 判为不匹配。
    }
    map.set(name, content)
  }
  return map
}

// 把一段验证者/critic 文本解析成判词，并对 pass 证据做磁盘 file/quote 核验（失败降为 unknown）。
export async function parseAndVerifyVerdict(text, cwd) {
  const parsed = parseVerdict(text)
  let verdict = parsed.verdict
  let note = parsed.note ?? ''
  if (verdict === 'pass') {
    const fileContents = await loadEvidenceFileContents(cwd, parsed.evidence)
    const authenticity = assessEvidenceAuthenticity(parsed.evidence, fileContents)
    if (!authenticity.ok) {
      verdict = 'unknown'
      note = [note, authenticity.reason].filter(Boolean).join('；')
    }
  }
  return { ...parsed, verdict, note, verifiedEvidence: verdict === 'pass' }
}
