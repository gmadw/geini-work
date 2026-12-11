// 内置安全守卫：在 Bash 真正执行前检查不可逆操作。
// 规则来自用户实测有效的 ~/.agents/hooks/guard.py，这里做成平台无关的内置钩子，
// 不依赖用户自己安装脚本，也不能通过配置关闭——安全底线不该是可选插件。
//
// 返回 action：
//   deny  直接拒绝，不给执行机会
//   ask   需要人工确认（非交互宿主会按拒绝处理）
//   pass  放行

function rx(pattern, ignoreCase = true) {
  return new RegExp(pattern, ignoreCase ? 'i' : '')
}

// 规则表：(正则, 动作, 原因)。匹配整条命令，可覆盖 cmd /c、powershell -Command 等嵌套写法。
const RULES = [
  // 直接销毁数据
  [rx(String.raw`\bdiskpart\b`), 'deny', 'diskpart 可清空磁盘或分区'],
  [rx(String.raw`\bformat(\.com)?\s+(?:\/|[a-zA-Z]:)`), 'deny', 'format 会格式化整个卷'],
  [rx(String.raw`\bformat-volume\b`), 'deny', 'Format-Volume 会格式化整个卷'],
  [rx(String.raw`\bclear-disk\b`), 'deny', 'Clear-Disk 会清空整块磁盘'],
  [rx(String.raw`\bremove-partition\b`), 'deny', 'Remove-Partition 会删除磁盘分区'],
  [rx(String.raw`\bcipher\b[^;&|]*(?:\s|^)\/w\b`), 'deny', 'cipher /w 覆写卷上全部空闲空间，已删文件将无法恢复'],
  [rx(String.raw`\bsdelete(32|64)?(\.exe)?\b`), 'deny', 'sdelete 是安全擦除工具，删除不可恢复'],
  [rx(String.raw`\bshred\b`), 'deny', 'shred 是安全擦除工具，删除不可恢复'],
  [rx(String.raw`\bmkfs`), 'deny', 'mkfs 会新建文件系统覆盖原有数据'],
  [rx(String.raw`\bdd\b[^;&|]*of=\/dev\/`), 'deny', 'dd 正在向块设备写入，会覆盖原有内容'],
  [rx(String.raw`\bdd\b[^;&|]*of=\\\\\.\\[a-zA-Z]:`), 'deny', 'dd 正在向 Windows 原始设备写入'],
  [rx(String.raw`\bmv\b[^;&|]*\/dev\/null`), 'deny', 'mv 目标为 /dev/null，数据将被丢弃'],
  [rx(String.raw`\b(?:rd|rmdir)\b[^;&|]*(?:\s|^)\/s\b`), 'deny', 'rd /s 递归删除目录树，不进回收站'],
  [rx(String.raw`\bdel(\.exe)?\b[^;&|]*(?:\s|^)\/s\b`), 'deny', 'del /s 递归删除目录树下所有匹配文件'],
  [rx(String.raw`\bremove-item\b[^;&|]*-recurse[^;&|]*-force|\bremove-item\b[^;&|]*-force[^;&|]*-recurse`), 'deny', 'Remove-Item -Recurse -Force 递归强删，不进回收站'],
  [rx(String.raw`\b(?:del|erase|ri|rd)\b[^;&|]*-recurse[^;&|]*-force|\b(?:del|erase|ri|rd)\b[^;&|]*-force[^;&|]*-recurse`), 'deny', '递归强删（PowerShell 别名），不进回收站'],
  [rx(String.raw`\bremove-item(property)?\b[^;&|]*hklm:`), 'deny', '正在删除 HKLM 注册表项，无撤销手段'],

  // 摧毁恢复手段
  [rx(String.raw`\bvssadmin\b[^;&|]*delete\s+shadows`), 'deny', '删除卷影副本/系统还原点，失去恢复手段'],
  [rx(String.raw`\bwmic\b[^;&|]*shadowcopy`), 'deny', 'wmic 正在删除卷影副本'],
  [rx(String.raw`\bwbadmin\b[^;&|]*delete\s+catalog`), 'deny', 'wbadmin 正在删除备份目录'],
  [rx(String.raw`\bwevtutil\b[^;&|]*(?:\s|^)cl\b`), 'deny', 'wevtutil cl 清空事件日志'],
  [rx(String.raw`\bclear-eventlog\b`), 'deny', 'Clear-EventLog 清空事件日志'],
  [rx(String.raw`\bdisable-computerrestore\b`), 'deny', '关闭系统还原，失去恢复手段'],

  // 破坏系统可启动性/系统组件
  [rx(String.raw`\bbcdedit\b[^;&|]*\/(?:set|delete|create|copy)\b`), 'deny', 'bcdedit 修改引导配置，可能导致系统无法启动'],
  [rx(String.raw`\breg(\.exe)?\s+delete\b`), 'deny', 'reg delete 删除注册表项，无撤销手段'],
  [rx(String.raw`\bsc(\.exe)?\s+delete\b`), 'deny', 'sc delete 永久删除系统服务'],
  [rx(String.raw`\bremove-service\b`), 'deny', 'Remove-Service 永久删除系统服务'],
  [rx(String.raw`\buninstall-windowsfeature\b`), 'deny', '卸载 Windows 服务器功能'],
  [rx(String.raw`\bdisable-windowsoptionalfeature\b`), 'deny', '卸载 Windows 可选组件'],
  [rx(String.raw`\bsystemreset\b`), 'deny', 'systemreset 触发整机重置'],

  // 开发数据不可逆：危险但有时合理，转人工确认
  [rx(String.raw`\bremove-item\b[^;&|]*-recurse`), 'ask', 'Remove-Item -Recurse 递归删除，不进回收站'],
  [rx(String.raw`\b(?:del|erase|ri|rd)\b[^;&|]*-recurse`), 'ask', '递归删除（PowerShell 别名），不进回收站'],
  [rx(String.raw`\bdel(\.exe)?\b[^;&|]*(?:\s|^)\/f\b`), 'ask', 'del /f 强制删除只读文件'],
  [rx(String.raw`\bfind\b[^;&|]*\s-delete\b`), 'ask', 'find -delete 永久删除匹配文件'],
  [rx(String.raw`\bgit\s+reset\b[^;&|]*--hard`), 'ask', 'git reset --hard 丢弃所有未提交修改'],
  [rx(String.raw`\bgit\s+clean\b[^;&|]*-[a-z]*f`), 'ask', 'git clean -f 永久删除未跟踪文件'],
  [rx(String.raw`\bgit\s+checkout\b[^;&|]*(?:--\s|\s\.(?![\w-]))`), 'ask', 'git checkout 正在丢弃工作区改动'],
  [rx(String.raw`\bgit\s+restore\b(?![^;&|]*--staged)`), 'ask', 'git restore 正在丢弃工作区改动'],
  [rx(String.raw`\bgit\s+push\b[^;&|]*(?:--force|\s-f\b)`), 'ask', 'git push --force 覆盖远端提交历史'],
  [rx(String.raw`\bgit\s+branch\b[^;&|]*\s-D\b`, false), 'ask', 'git branch -D 强制删除未合并分支'],
  [rx(String.raw`\bgit\s+stash\b[^;&|]*\b(?:drop|clear)\b`), 'ask', 'git stash drop/clear 丢弃暂存内容'],
  [rx(String.raw`\bgit\s+reflog\s+expire\b`), 'ask', 'reflog expire 抹掉操作历史'],
  [rx(String.raw`\bgit\s+gc\b[^;&|]*--prune=now`), 'ask', 'git gc --prune=now 立即清除悬空提交'],
  [rx(String.raw`\bgit\s+filter-branch\b`), 'ask', 'filter-branch 重写提交历史'],
]

// 扫描命令串里所有 GNU rm 调用：递归+强制直接拒绝，只有递归则转确认。
// echo/printf 这类纯输出命令里的字面文本不算调用，避免把文档内容当成命令。
function rmVerdict(command) {
  let verdict = null
  for (const segment of command.split(/&&|\|\||;|\|/)) {
    if (/^\s*(?:echo|printf|Write-Host|logger)\b/i.test(segment)) continue
    const match = /(?:^|[\s;&|"'/])rm\s+(.*)/i.exec(segment)
    if (!match) continue
    const tokens = match[1].match(/(?:^|\s)(-{1,2}[\w][\w-]*)/g) ?? []
    if (tokens.length === 0) continue
    const shorts = tokens.filter(token => !token.trimStart().startsWith('--')).map(token => token.trim().slice(1)).join('')
    const longs = new Set(tokens.filter(token => token.trimStart().startsWith('--')).map(token => token.trim().slice(2).toLowerCase()))
    const short = shorts.toLowerCase()
    if (longs.size && [...longs].every(item => item === 'version' || item === 'help')) continue
    const recursive = short.includes('r') || longs.has('recursive')
    const force = short.includes('f') || longs.has('force')
    if (recursive && force) return 'deny'
    if (recursive && verdict === null) verdict = 'ask'
  }
  return verdict
}

export function evaluateCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return { action: 'pass', reason: '' }
  const rm = rmVerdict(command)
  if (rm === 'deny') return { action: 'deny', reason: 'rm 同时带递归与强制标志，递归强删不进回收站' }
  const asks = []
  if (rm === 'ask') asks.push('rm 带递归标志(-r)，不进回收站')
  for (const [pattern, action, reason] of RULES) {
    const match = pattern.exec(command)
    if (!match) continue
    const detail = `${reason}（命中：${match[0].slice(0, 60)}）`
    if (action === 'deny') return { action: 'deny', reason: detail }
    asks.push(detail)
  }
  return asks.length > 0 ? { action: 'ask', reason: asks[0] } : { action: 'pass', reason: '' }
}

// 只审 Bash 的 command；其他工具目前没有可执行命令。
export function guardToolUse(name, input) {
  if (name !== 'Bash') return { action: 'pass', reason: '' }
  return evaluateCommand(input?.command)
}
