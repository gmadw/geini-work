import path from 'node:path'
import { spawn } from 'node:child_process'

const OSC = '\u001b]'
const BEL = '\u0007'

export function hyperlink(url, text = url) {
  const target = String(url ?? '').trim()
  if (!target) return String(text ?? '')
  return `${OSC}8;;${target}${BEL}${text}${OSC}8;;${BEL}`
}

export function browserCommand(url, platform = process.platform) {
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '""', `"${url}"`], verbatim: true }
  }
  if (platform === 'darwin') return { command: 'open', args: [url], verbatim: false }
  return { command: 'xdg-open', args: [url], verbatim: false }
}

// 打开本地文件的命令。Windows 的 start 不返回失败，改用 PowerShell 的 Start-Process 才能
// 区分「没有默认程序」；路径通过环境变量传入，避免引号与注入问题。
export function fileCommand(file, platform = process.platform) {
  if (platform === 'win32') {
    return {
      command: 'powershell',
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:GEINI_OPEN_TARGET -ErrorAction Stop'],
      env: { GEINI_OPEN_TARGET: String(file) },
    }
  }
  if (platform === 'darwin') return { command: 'open', args: [String(file)] }
  return { command: 'xdg-open', args: [String(file)] }
}

export function openBrowser(url, { platform = process.platform, run = spawn } = {}) {
  const target = String(url ?? '').trim()
  if (!target) return false
  const { command, args, verbatim } = browserCommand(target, platform)
  try {
    const child = run(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
    })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

// 用系统默认程序打开文件，并把「没有默认程序 / 启动失败」如实返回给调用方。
export function openFile(file, { platform = process.platform, run = spawn, timeout = 5000 } = {}) {
  const target = String(file ?? '').trim()
  if (!target) return Promise.resolve({ ok: false, error: '文件路径为空' })
  const spec = fileCommand(target, platform)
  return new Promise(resolve => {
    let timer = 0
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    let child
    try {
      child = run(spec.command, spec.args, {
        stdio: 'ignore',
        windowsHide: true,
        env: spec.env ? { ...process.env, ...spec.env } : process.env,
      })
    } catch (error) {
      finish({ ok: false, error: error.message })
      return
    }
    child.on('error', error => finish({ ok: false, error: error.message }))
    child.on('close', code => {
      if (code === 0) finish({ ok: true })
      else finish({ ok: false, error: `没有默认程序可以打开 ${path.extname(target) || '这种'} 文件` })
    })
    // 某些启动器会等到被打开的程序退出；接口不能一直挂着，超时就当作已启动。
    timer = setTimeout(() => finish({ ok: true }), timeout)
  })
}