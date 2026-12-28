// AI生成
import { isVerificationCommand } from '../completion-gate.ts'

function normalizedFiles(handoff) {
  return (handoff.files ?? []).map(file => String(file).replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean)
}

function patchFiles(patchText) {
  const files = new Set()
  for (const match of String(patchText).matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    files.add(match[2])
  }
  for (const match of String(patchText).matchAll(/^\+\+\+ (?:b\/)?([^\n]+)$/gm)) {
    if (match[1] !== '/dev/null') files.add(match[1])
  }
  return files
}

function symbolClaims(handoff) {
  const claims = []
  for (const change of handoff.changes ?? []) {
    for (const match of String(change).matchAll(/(?:接口|类|函数|方法|常量|类型|interface|class|function|type|const)\s+([A-Za-z_$][\w$]*)/g)) {
      claims.push(match[1])
    }
  }
  return [...new Set(claims)]
}

export function auditHandoff(handoff, patchText) {
  const errors = []
  const files = normalizedFiles(handoff)
  const patched = patchFiles(patchText)
  for (const file of files) {
    if (!patched.has(file)) errors.push(`交接声称改动 ${file}，但补丁中没有该文件`)
  }
  if (!files.length && patched.size) errors.push('补丁包含文件改动，但交接文件清单为空')
  const addedLines = String(patchText).split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n')
  for (const symbol of symbolClaims(handoff)) {
    if (!addedLines.includes(symbol)) errors.push(`交接声称新增符号 ${symbol}，但补丁新增行中找不到`)
  }
  if (handoff.verification === 'verified') {
    const commands = (handoff.verificationCommands ?? []).filter(command => isVerificationCommand(command))
    if (!commands.length) errors.push('交接声称 verified，但没有宿主记录的真实验证命令成功证据')
  }
  return { ok: errors.length === 0, errors }
}
