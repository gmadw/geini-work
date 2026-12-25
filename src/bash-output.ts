// Bash 超长输出的收敛策略：全文先落会话产物文件，上下文只拿头尾预览与文件指针，
// 既保住末尾的失败摘要，又能按路径捞回被省略的中段。
import { headTailPreview, lastExitCode } from '../core/tool-output.ts'

export async function formatLongBashOutput(text, ctx, limit) {
  // 退出码在拼归档脚注之前先解析出来：超长归档路径会把末尾 [exit code: N] 挤出 lastExitCode 的窗口。
  const exitCode = lastExitCode(text)
  let file = null
  if (typeof ctx?.saveArtifact === 'function') {
    try {
      file = await ctx.saveArtifact(text, { prefix: 'bash-output' })
    } catch {
      // 归档失败仍返回头尾预览，不能因存盘失败让已执行完的命令报错。
    }
  }
  const footer = file
    ? `\n\n[full Bash output (${text.length} chars) archived to ${file}; Read or Grep that file to inspect the omitted middle]`
    : ''
  const exitTail = exitCode !== null ? `\n[exit code: ${exitCode}]` : ''
  return headTailPreview(text, limit - footer.length - exitTail.length).text + footer + exitTail
}