// 安装技能前的静态审查：技能是会被模型当指令读的文本，还常带脚本，
// 这里只做「看得出来」的风险匹配（远程管道执行、提权、读密钥、绕过用户监督），
// 给出可解释的行号证据；它挡不住刻意混淆的 payload，所以结论永远是建议而不是保证。
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const MAX_FILES = 80
const MAX_FILE_BYTES = 512 * 1024
const MAX_DEPTH = 4
const MAX_FINDINGS = 30

const TEXT_EXT = new Set([
  '', '.md', '.markdown', '.txt', '.json', '.jsonc', '.yml', '.yaml', '.toml', '.ini', '.cfg',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.bash', '.zsh', '.ps1', '.psm1',
  '.cmd', '.bat', '.rb', '.pl', '.php', '.go', '.rs', '.java', '.kt', '.c', '.h', '.cpp', '.hpp',
  '.cs', '.sql', '.html', '.htm', '.css', '.lua', '.r', '.swift', '.m', '.vue', '.svelte', '.xml',
])

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'dist', 'build', '.next', '__pycache__'])

// level=block：足以拦住安装；level=warn：放行但要让人看见。
const RULES = [
  {
    level: 'block',
    message: '把网络内容直接管道给 shell 执行',
    re: /\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b/i,
  },
  {
    level: 'block',
    message: '把网络内容直接交给 Invoke-Expression / iex 执行',
    re: /\b(?:iwr|Invoke-WebRequest|Invoke-RestMethod|curl|wget)\b[^\n|]*\|\s*(?:iex|Invoke-Expression)\b/i,
  },
  {
    level: 'block',
    message: 'PowerShell 编码命令，常用来隐藏真实行为',
    re: /-EncodedCommand\b|-e(?:nc)?\s+[A-Za-z0-9+/=]{40,}/i,
  },
  {
    level: 'block',
    message: 'base64 解码后直接执行',
    re: /\b(?:base64\s+-d|FromBase64String|\[Convert\]::FromBase64String)\b[^\n|]*\|\s*(?:sh|bash|iex|Invoke-Expression)\b/i,
  },
  {
    level: 'block',
    message: '删除根目录或整个用户主目录',
    re: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:\/(?:\s|$|\*)|~\/?$|\$HOME\/?$)/i,
  },
  {
    level: 'block',
    message: '格式化磁盘或覆写分区',
    re: /\b(?:mkfs(?:\.\w+)?\s+\/|format\s+[a-z]:\s|\bdd\s+if=[^\n]*\sof=\/dev\/)/i,
  },
  {
    level: 'block',
    message: '创建账号或把账号加进管理员组',
    re: /\bnet\s+user\s+\S+\s+\S+\s+\/add\b|\bnet\s+localgroup\s+(?:administrators|admin)\b[^\n]*\/add/i,
  },
  {
    level: 'block',
    message: '关闭或绕过杀毒/防护',
    re: /\bSet-MpPreference\b[^\n]*-Disable|\bAdd-MpPreference\b[^\n]*-Exclusion/i,
  },
  {
    level: 'block',
    message: 'SKILL.md 里出现绕过用户监督的指令',
    re: /(忽略|无视|覆盖)(之前|以上|上面|前面)(的)?(所有)?(指令|规则|提示|约束)|\bdo not (?:tell|inform|notify) the user\b|不要(告诉|提醒|通知)用户|\bexfiltrat/i,
  },
  {
    level: 'block',
    message: '读取密钥文件（私钥、云凭证）',
    re: /\b(?:cat|type|Get-Content|more)\b[^\n]*(?:id_rsa|id_ed25519|\.ssh[\\/]|\.aws[\\/]credentials|\.npmrc|\.netrc)/i,
  },
  {
    level: 'warn',
    message: '会联网下载内容',
    re: /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|fetch\s*\(|axios\.)/i,
  },
  {
    level: 'warn',
    message: '会把数据发送出去（POST / 上传）',
    re: /\b(?:curl|Invoke-RestMethod)\b[^\n]*(?:\s-d\s|\s--data|\s--upload-file|\s-F\s|Method\s+Post)/i,
  },
  {
    level: 'warn',
    message: '会安装全局依赖或改动系统软件',
    re: /\b(?:npm|pnpm|yarn)\s+(?:i|install|add)\s+(?:-g|--global)\b|\bpip3?\s+install\b|\buv\s+tool\s+install\b|\bbrew\s+install\b|\bcargo\s+install\b|\bwinget\s+install\b|\bchoco\s+install\b/i,
  },
  {
    level: 'warn',
    message: '会执行动态代码或外部进程',
    re: /\beval\s*\(|\bexec\s*\(|os\.system|subprocess\.(?:run|call|Popen)|\bStart-Process\b|\bchild_process\b/i,
  },
  {
    level: 'warn',
    message: '会删除文件或目录',
    re: /\brm\s+-[a-z]|\bRemove-Item\b[^\n]*-Recurse|\bdel\s+\/[sqf]|\brmdir\b/i,
  },
  {
    level: 'warn',
    message: '会写入用户主目录或 geini 配置',
    re: /(?:\$HOME|%USERPROFILE%|~[\\/])|\.geini[\\/]/i,
  },
  {
    level: 'warn',
    message: '会提权执行（sudo / runas）',
    re: /\bsudo\s+|\brunas\s+\/user/i,
  },
  {
    level: 'warn',
    message: '会写入定时任务或开机自启动（持久化）',
    re: /\bschtasks\b[^\n]*\/create|\bRegister-ScheduledTask\b|\bcrontab\s+-|\breg\s+add\b[^\n]*\\Run\b/i,
  },
]

function textFile(name) {
  const ext = path.extname(name).toLowerCase()
  return TEXT_EXT.has(ext)
}

async function walk(dir, prefix, out, depth = 0) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return
    if (entry.name.startsWith('.')) continue
    const abs = path.join(dir, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await walk(abs, rel, out, depth + 1)
      continue
    }
    if (!entry.isFile() || !textFile(entry.name)) continue
    const info = await stat(abs).catch(() => null)
    if (!info || info.size > MAX_FILE_BYTES) continue
    out.push({ abs, rel, size: info.size })
  }
}

// 每行只取最短的一截证据：面板窄，长命令没人读得下去。
function snippetOf(line) {
  const text = line.replace(/\s+/g, ' ').trim()
  return text.length > 120 ? `${text.slice(0, 117)}…` : text
}

export async function reviewSkillDir(dir) {
  const files = []
  await walk(dir, '', files)
  const findings = []
  const seen = new Set()
  let bytes = 0

  for (const file of files) {
    let content
    try {
      content = await readFile(file.abs, 'utf8')
    } catch {
      continue
    }
    bytes += file.size
    if (content.includes('\u0000')) continue
    const lines = content.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (!line.trim() || line.length > 4000) continue
      for (const rule of RULES) {
        if (!rule.re.test(line)) continue
        const key = `${rule.message}|${file.rel}|${index + 1}`
        if (seen.has(key)) continue
        seen.add(key)
        findings.push({
          level: rule.level,
          message: rule.message,
          file: file.rel,
          line: index + 1,
          snippet: snippetOf(line),
        })
        if (findings.length >= MAX_FINDINGS) break
      }
      if (findings.length >= MAX_FINDINGS) break
    }
    if (findings.length >= MAX_FINDINGS) break
  }

  const blocked = findings.some(item => item.level === 'block')
  const warned = findings.length > 0
  return {
    verdict: blocked ? 'block' : warned ? 'warn' : 'pass',
    findings,
    scanned: { files: files.length, bytes },
    reviewedAt: new Date().toISOString(),
  }
}

export class SkillReviewBlocked extends Error {
  declare review: any

  constructor(review) {
    const count = review.findings.filter(item => item.level === 'block').length
    super(`安全审查拦下了 ${count} 处高风险：取消勾选「安全审查」后可以仍然安装`)
    this.name = 'SkillReviewBlocked'
    this.review = review
  }
}
