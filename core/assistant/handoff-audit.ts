// AI生成
import { isVerificationCommand } from '../completion-gate.ts'

// normalizeHandoff 对 files 的截断上限：达到上限时清单本身不完整，不做 patch → files 的反向误杀。
const MAX_MANIFEST_FILES = 100
const ADDITION_WORD = /新增|添加|新建|新定义|新加|\badd(?:ed|s)?\b|\bintroduce(?:d|s)?\b/i

function cleanPath(value) {
  return String(value ?? '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\.\//, '')
}

function normalizedFiles(handoff) {
  return (handoff.files ?? []).map(file => cleanPath(file)).filter(Boolean)
}

function patchFiles(patchText) {
  const files = new Set()
  for (const match of String(patchText).matchAll(/^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/gm)) {
    const file = cleanPath(match[2])
    if (file) files.add(file)
  }
  for (const match of String(patchText).matchAll(/^\+\+\+ (?:"?b\/)?([^\n]+)$/gm)) {
    const file = cleanPath(match[1])
    if (file && file !== '/dev/null') files.add(file)
  }
  return files
}

function symbolClaims(handoff) {
  const claims = []
  for (const change of handoff.changes ?? []) {
    // 只有明确“新增”的声明才要求出现在补丁 + 行；“修改/修复/删除函数 X”不要求函数签名行本身被改动。
    const text = String(change)
    if (!ADDITION_WORD.test(text)) continue
    for (const match of text.matchAll(/(?:接口|类|函数|方法|常量|类型|interface|class|function|type|const)\s+([A-Za-z_$][\w$]*)/g)) {
      claims.push(match[1])
    }
  }
  return [...new Set(claims)]
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasWholeSymbol(addedLines, symbol) {
  return new RegExp(`(?:^|[^\\w$])${escapeRegExp(symbol)}(?:$|[^\\w$])`, 'm').test(addedLines)
}

export function auditHandoff(handoff, patchText) {
  const errors = []
  const rawPatch = String(patchText ?? '')
  // 无补丁（非 worktree 未开 collectPatch、非 git 目录、只读侦察、净改动为空）时跳过补丁文件集与新增行核验，
  // 但仍保留下方 verified 证据核验，绝不把“没有补丁可比”当成 verified 放行。
  if (rawPatch.trim()) {
    const files = normalizedFiles(handoff)
    const declared = new Set(files)
    const patched = patchFiles(rawPatch)
    for (const file of declared) {
      if (!patched.has(file)) errors.push(`交接声称改动 ${file}，但补丁中没有该文件`)
    }
    if (!files.length && patched.size) errors.push('补丁包含文件改动，但交接文件清单为空')
    if (files.length > 0 && files.length < MAX_MANIFEST_FILES) {
      for (const file of patched) {
        if (!declared.has(file)) errors.push(`补丁包含 ${file} 的改动，但交接文件清单未列出`)
      }
    }
    const addedLines = rawPatch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n')
    for (const symbol of symbolClaims(handoff)) {
      if (!hasWholeSymbol(addedLines, symbol)) errors.push(`交接声称新增符号 ${symbol}，但补丁新增行中找不到`)
    }
  }
  if (handoff.verification === 'verified') {
    const commands = (handoff.verificationCommands ?? []).filter(command => isVerificationCommand(command))
    if (!commands.length) errors.push('交接声称 verified，但没有宿主记录的真实验证命令成功证据')
  }
  return { ok: errors.length === 0, errors }
}
