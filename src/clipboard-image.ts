// 从系统剪贴板读取图片并保存到工作区上传目录，供 TUI 粘贴图片使用。
// Windows 走 PowerShell + System.Windows.Forms；macOS 优先 pngpaste，再退回 osascript；
// Linux 依次尝试 wl-paste（Wayland）与 xclip（X11）。全部只读取位图，不改剪贴板。
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MAX_MEDIA_BYTES, mediaReferencesFromPaths } from './media.ts'
import { t } from '../core/i18n.ts'
import { assertPrivateDir, chmodPrivate, privateTempDir } from './private-fs.ts'

export type ClipboardImageResult =
  | { ok: true; media: { path: string; name: string; size: number; kind: string; mediaType: string } }
  | { ok: false; reason: 'empty' | 'error'; message?: string }

// 测试注入点：返回退出码与捕获到的 stdout/stderr，不直接接触真实剪贴板。
export type ClipboardRunner = (
  command: string,
  args: string[],
  options: { env?: Record<string, string>; timeoutMs: number; maxOutput: number },
) => Promise<{ code: number | null; stdout: Buffer; stderr: Buffer; notFound?: boolean; timedOut?: boolean; overflow?: boolean }>

const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$img = [System.Windows.Forms.Clipboard]::GetImage()',
  'if ($null -ne $img) {',
  '  $img.Save($env:GEINI_CLIP_IMAGE_OUT, [System.Drawing.Imaging.ImageFormat]::Png)',
  '  $img.Dispose()',
  '  exit 0',
  '}',
  // 截图工具/浏览器有时只登记 PNG 数据流，没有 DIB 位图；GetImage 拿不到时再读 PNG 流。
  '$png = [System.Windows.Forms.Clipboard]::GetData("PNG")',
  'if ($png -is [System.IO.Stream]) {',
  '  $fs = [System.IO.File]::Create($env:GEINI_CLIP_IMAGE_OUT)',
  '  try { $png.Position = 0; $png.CopyTo($fs) } finally { $fs.Dispose() }',
  '  exit 0',
  '}',
  'exit 3',
].join('\n')

const MAC_SCRIPT = [
  'on run argv',
  'try',
  'set pngData to the clipboard as «class PNGf»',
  'on error',
  'return "empty"',
  'end try',
  'set f to open for access POSIX file (item 1 of argv) with write permission',
  'write pngData to f',
  'close access f',
  'end run',
].join('\n')

function runProcess(command: string, args: string[], { env, timeoutMs, maxOutput }: any): ReturnType<ClipboardRunner> {
  return new Promise(resolve => {
    let child: any
    try {
      child = spawn(command, args, {
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), notFound: (error as any)?.code === 'ENOENT' })
      return
    }
    const stdout: any[] = []
    const stderr: any[] = []
    let outputSize = 0
    let errorSize = 0
    let settled = false
    let overflow = false
    let timedOut = false
    const finish = (result: any) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), ...result })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      finish({ code: null, timedOut: true })
    }, timeoutMs)
    child.stdout.on('data', chunk => {
      outputSize += chunk.length
      if (outputSize > maxOutput) {
        overflow = true
        child.kill()
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', chunk => {
      if (errorSize >= 2048) return
      const take = chunk.subarray(0, 2048 - errorSize)
      stderr.push(take)
      errorSize += take.length
    })
    child.once('error', (error: any) => {
      finish({ code: null, notFound: error?.code === 'ENOENT' })
    })
    child.once('close', (code: number | null) => {
      finish({ code, overflow, timedOut })
    })
  })
}

function bytesOf(stdout: any) {
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? [])
}

function stderrText(buffer: any) {
  return bytesOf(buffer).toString('utf8').trim().slice(0, 200)
}

async function hasContent(file: string) {
  try {
    const info = await stat(file)
    return info.isFile() && info.size > 0
  } catch {
    // 文件不存在就是没有保存成功，交由调用方按空剪贴板或错误处理。
    return false
  }
}

async function pasteTarget(cwd: string, now: number) {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 17)
  // 时间戳可预测：加随机后缀，避免同机其他用户按名字猜测/抢占临时截图。
  const name = `pasted-image-${stamp}-${randomBytes(4).toString('hex')}.png`
  const candidates = [
    { dir: path.join(cwd, '.geini', 'uploads'), privateDir: false },
    { dir: privateTempDir('paste-images'), privateDir: true },
  ]
  for (const { dir, privateDir } of candidates) {
    try {
      if (privateDir) await assertPrivateDir(dir)
      else await mkdir(dir, { recursive: true })
      return { file: path.join(dir, name), name }
    } catch {
      // 工作区不可写时退到系统临时目录，至少让这条消息能把图片发出去。
    }
  }
  throw new Error(t('找不到可保存剪贴板图片的目录'))
}

async function finish(file: string, cwd: string): Promise<ClipboardImageResult> {
  if (!(await hasContent(file))) return { ok: false, reason: 'error', message: t('剪贴板图片没有保存成功') }
  await chmodPrivate(file)
  try {
    const refs = await mediaReferencesFromPaths([file], cwd)
    return { ok: true, media: refs[0] }
  } catch (error) {
    return { ok: false, reason: 'error', message: error?.message ?? String(error) }
  }
}

function failure(result: any, command: string): ClipboardImageResult {
  if (result?.overflow) return { ok: false, reason: 'error', message: t('剪贴板图片超过 25 MiB') }
  if (result?.timedOut) return { ok: false, reason: 'error', message: t('{command} 读取剪贴板超时', { command }) }
  const detail = stderrText(result?.stderr)
  return { ok: false, reason: 'error', message: detail || t('{command} 退出码 {code}', { command, code: result?.code ?? 'null' }) }
}

// 读取剪贴板里的图片位图；没有图片时返回 reason: 'empty'，不抛错。
export async function readClipboardImage({
  cwd = process.cwd(),
  platform = process.platform,
  run = runProcess,
  now = Date.now(),
  timeoutMs = 4000,
}: any = {}): Promise<ClipboardImageResult> {
  let target: { file: string; name: string }
  try {
    target = await pasteTarget(cwd, typeof now === 'function' ? now() : now)
  } catch (error) {
    return { ok: false, reason: 'error', message: error?.message ?? String(error) }
  }
  const maxOutput = MAX_MEDIA_BYTES + 1024
  const options = { timeoutMs, maxOutput }

  if (platform === 'win32') {
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_SCRIPT]
    let result = await run('powershell', args, { ...options, env: { GEINI_CLIP_IMAGE_OUT: target.file } })
    if (result?.notFound) result = await run('pwsh', args, { ...options, env: { GEINI_CLIP_IMAGE_OUT: target.file } })
    if (result?.notFound) return { ok: false, reason: 'error', message: t('Windows 需要 PowerShell 才能读取剪贴板图片') }
    if (result?.code === 3) return { ok: false, reason: 'empty' }
    if (result?.code !== 0) return failure(result, 'PowerShell')
    return finish(target.file, cwd)
  }

  if (platform === 'darwin') {
    const png = await run('pngpaste', [target.file], options)
    if (!png?.notFound) {
      if (png?.code === 0 && (await hasContent(target.file))) return finish(target.file, cwd)
      if (png?.code === 0) return { ok: false, reason: 'empty' }
      if (png?.overflow || png?.timedOut) return failure(png, 'pngpaste')
    }
    const osa = await run('osascript', ['-e', MAC_SCRIPT, target.file], options)
    if (osa?.notFound) return { ok: false, reason: 'error', message: t('macOS 需要 osascript（或 pngpaste）才能读取剪贴板图片') }
    if (osa?.code === 0 && (await hasContent(target.file))) return finish(target.file, cwd)
    if (osa?.code === 0 && bytesOf(osa.stdout).toString('utf8').includes('empty')) return { ok: false, reason: 'empty' }
    if (osa?.code === 0) return { ok: false, reason: 'empty' }
    return failure(osa, 'osascript')
  }

  // 其他平台按 Linux 桌面处理：Wayland 的 wl-paste 优先，X11 退回 xclip。
  const probes: Array<[string, string[]]> = [
    ['wl-paste', ['--type', 'image/png']],
    ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']],
  ]
  const EMPTY_HINTS = /not available|no image|nothing is copied|no selection|no suitable type|target .*not/i
  let sawCommand = false
  let lastFailure: ClipboardImageResult | null = null
  for (const [command, args] of probes) {
    const result = await run(command, args, options)
    if (result?.notFound) continue
    sawCommand = true
    if (result?.overflow || result?.timedOut) {
      lastFailure = failure(result, command)
      continue
    }
    const bytes = bytesOf(result?.stdout)
    if (result?.code === 0 && bytes.length > 0) {
      try {
        await writeFile(target.file, bytes)
      } catch (error) {
        return { ok: false, reason: 'error', message: error?.message ?? String(error) }
      }
      return finish(target.file, cwd)
    }
    // xclip 在剪贴板里没有图片时会以非零退出并打印 “target ... not available”，按空剪贴板处理。
    if (result?.code !== 0 && !EMPTY_HINTS.test(stderrText(result?.stderr))) lastFailure = failure(result, command)
  }
  if (!sawCommand) return { ok: false, reason: 'error', message: t('读取剪贴板图片需要安装 wl-paste 或 xclip') }
  return lastFailure ?? { ok: false, reason: 'empty' }
}