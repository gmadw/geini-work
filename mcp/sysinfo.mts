// 运行环境事实：system / disk / processes / user / network / env-names / paths。
// 目的是把「先确认环境再动手」变成一次工具调用，而不是让模型去猜平台差异。
// 环境变量只列名字与是否已设置，绝不输出值，避免把密钥写进会话记录。

import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import { startServer, defineTool, text } from './_lib/server.mts'
import { APP_VERSION } from '../src/version.ts'
import { optionalString, optionalBool, optionalInt, resolveInside, formatBytes } from './_lib/args.mts'

// 进程列表只能问系统：Windows 用 tasklist，POSIX 用 ps。两者都只读、都不需要额外依赖。
function runCommand(command, args, timeout = 8000) {
  return new Promise(resolve => {
    let stdout = ''
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(command, args, { windowsHide: true })
    const timer = setTimeout(() => {
      child.kill()
      finish({ text: stdout, error: `超时（${timeout}ms）` })
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      // 进程很多时输出可达数 MB，超出后丢弃尾部：只要最前面几条。
      if (stdout.length < 512 * 1024) stdout += chunk
    })
    child.on('error', error => finish({ text: stdout, error: error.message }))
    child.on('close', code => finish({ text: stdout, code }))
  })
}

function parseTasklist(csv) {
  const rows = []
  for (const line of String(csv).split(/\r?\n/)) {
    const fields = [...line.matchAll(/"([^"]*)"/g)].map(match => match[1])
    if (fields.length < 5) continue
    const [, pid, , , memory] = fields
    const kb = Number(String(memory).replace(/[^\d]/g, ''))
    if (!Number.isFinite(kb)) continue
    rows.push({ pid: Number(pid), mem: kb * 1024, cpu: null, name: fields[0] })
  }
  return rows
}

function parsePs(output) {
  const rows = []
  for (const line of String(output).split(/\r?\n/).slice(1)) {
    const match = line.match(/^\s*(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (!match) continue
    rows.push({
      pid: Number(match[1]),
      cpu: Number(match[2]),
      mem: Number(match[4]) * 1024,
      name: match[5].trim(),
    })
  }
  return rows
}

const tools = [
  defineTool({
    name: 'system',
    description: '操作系统、CPU、内存、Node 版本、主机名与运行时长。写跨平台代码或排查环境差异前先看这个。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const cpus = os.cpus()
      const load = os.loadavg()
      return text(
        [
          `platform: ${process.platform} (${os.type()} ${os.release()})`,
          `arch: ${process.arch}`,
          `hostname: ${os.hostname()}`,
          `cpu: ${cpus[0]?.model ?? 'unknown'} × ${cpus.length}`,
          `memory: total ${formatBytes(os.totalmem())}, free ${formatBytes(os.freemem())}`,
          `load: ${load.map(value => value.toFixed(2)).join(' / ')}`,
          `uptime: ${Math.round(os.uptime() / 60)} min`,
          `node: ${process.version} (${process.execPath})`,
          `cwd: ${process.cwd()}`,
          `shell: ${process.env.SHELL ?? process.env.ComSpec ?? '(unknown)'}`,
        ].join('\n'),
      )
    },
  }),

  defineTool({
    name: 'disk',
    description: '某个路径所在分区的总容量、可用容量与占用率。判断「磁盘满了」类问题。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '工作区内的路径，默认工作区根' } },
    },
    run: async args => {
      const root = process.cwd()
      const target = args?.path ? resolveInside(root, args.path) : root
      const info = await statfs(target).catch(error => {
        throw new Error(`读取 ${target} 的磁盘信息失败：${error.message}`)
      })
      const total = info.blocks * info.bsize
      const free = info.bavail * info.bsize
      const used = total - info.bfree * info.bsize
      const percent = total > 0 ? ((used / total) * 100).toFixed(1) : '0.0'
      return text(
        [
          `path: ${target}`,
          `total: ${formatBytes(total)}`,
          `used: ${formatBytes(used)} (${percent}%)`,
          `available: ${formatBytes(free)}`,
        ].join('\n'),
      )
    },
  }),

  defineTool({
    name: 'processes',
    description:
      '占用最高的进程（按内存或 CPU）。排查「机器变卡 / 内存一直涨」时先看这个；Windows 的 tasklist 不提供 CPU 占用，那一列显示 -。',
    inputSchema: {
      type: 'object',
      properties: {
        sort: { type: 'string', enum: ['mem', 'cpu'], description: '排序字段，默认 mem' },
        limit: { type: 'integer', description: '返回条数，默认 10，最大 50' },
      },
    },
    run: async args => {
      const sort = optionalString(args, 'sort', 'mem') === 'cpu' ? 'cpu' : 'mem'
      const limit = optionalInt(args, 'limit', 10, { min: 1, max: 50 })
      const isWindows = process.platform === 'win32'
      const result: any = isWindows
        ? await runCommand('tasklist', ['/FO', 'CSV', '/NH'])
        : await runCommand('ps', ['-axo', 'pid,pcpu,pmem,rss,comm'])
      if (result.error) {
        throw new Error(`读取进程列表失败（${isWindows ? 'tasklist' : 'ps'}）：${result.error}`)
      }
      const rows = isWindows ? parseTasklist(result.text) : parsePs(result.text)
      if (rows.length === 0) throw new Error('没有解析到任何进程：可能是系统限制了进程枚举权限')
      const sorted = [...rows].sort((a, b) =>
        sort === 'cpu' ? (b.cpu ?? -1) - (a.cpu ?? -1) : b.mem - a.mem,
      )
      const shown = sorted.slice(0, limit)
      const lines = shown.map(row => {
        const cpu = row.cpu === null ? '-' : `${row.cpu.toFixed(1)}%`
        const name = row.name.length > 48 ? `${row.name.slice(0, 47)}…` : row.name
        return `${String(row.pid).padStart(7)}  ${formatBytes(row.mem).padStart(10)}  ${cpu.padStart(6)}  ${name}`
      })
      return text(
        [
          `platform: ${process.platform} · ${rows.length} processes (top ${shown.length} by ${sort})`,
          '',
          '    pid         mem     cpu  name',
          ...lines,
        ].join('\n'),
      )
    },
  }),

  defineTool({
    name: 'user',
    description:
      '当前运行身份：用户名、uid/gid、home、shell。判断文件权限、路径展开、服务账号相关问题时先确认它。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const info = os.userInfo()
      return text(
        [
          `user: ${info.username}`,
          `uid: ${info.uid}`,
          `gid: ${info.gid}`,
          `home: ${info.homedir}`,
          `shell: ${info.shell || process.env.SHELL || process.env.ComSpec || '(unknown)'}`,
          `hostname: ${os.hostname()}`,
        ].join('\n'),
      )
    },
  }),

  defineTool({
    name: 'network',
    description:
      '本机网卡与地址（IPv4/IPv6、MAC、是否回环）。排查「服务只监听在 127.0.0.1」「局域网连不上」「用哪个 IP 访问」时先看这个。',
    inputSchema: {
      type: 'object',
      properties: {
        includeInternal: { type: 'boolean', description: '是否显示回环/内部网卡，默认 true' },
      },
    },
    run: async args => {
      const includeInternal = optionalBool(args, 'includeInternal', true)
      const lines = []
      for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
        for (const address of addresses ?? []) {
          if (!includeInternal && address.internal) continue
          lines.push(
            [
              name.padEnd(22),
              String(address.family).padEnd(6),
              address.address.padEnd(40),
              address.internal ? 'internal' : 'external',
              address.mac,
            ].join(' '),
          )
        }
      }
      return text(
        lines.length
          ? ['interface             family address                                  scope    mac', ...lines].join('\n')
          : '(没有可用网卡)',
      )
    },
  }),

  defineTool({
    name: 'env-names',
    description:
      '列出环境变量名与是否已设置（不输出值）。确认「这个变量到底有没有配」时用；敏感变量名会额外标注。',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: '只保留名字包含该子串的变量（忽略大小写）' },
        unset: { type: 'boolean', description: 'true 表示列出「文档里提到但当前没设置」的变量名' },
        names: { type: 'array', items: { type: 'string' }, description: '与 unset 搭配：要检查的变量名列表' },
      },
    },
    run: async args => {
      const filter = optionalString(args, 'filter').toLowerCase()
      const secret = /key|token|secret|password|passwd|credential|cookie|auth/i
      if (optionalBool(args, 'unset')) {
        const names = Array.isArray(args?.names) ? args.names : []
        if (names.length === 0) throw new Error('unset 模式需要提供 "names" 数组')
        const missing = names.filter(name => process.env[name] === undefined)
        return text(missing.length === 0 ? '(all set)' : missing.join('\n'))
      }
      const rows = Object.keys(process.env)
        .filter(name => !filter || name.toLowerCase().includes(filter))
        .sort()
        .map(name => `${name}${secret.test(name) ? '  [sensitive]' : ''}`)
      return text(rows.join('\n') || '(no matching variables)')
    },
  }),

  defineTool({
    name: 'paths',
    description: '常用目录与分隔符：home、临时目录、平台路径风格。写文件路径相关代码前确认，避免 Windows/POSIX 混用。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      return text(
        [
          `cwd: ${process.cwd()}`,
          `home: ${os.homedir()}`,
          `tmp: ${os.tmpdir()}`,
          `sep: ${JSON.stringify(path.sep)}`,
          `delimiter: ${JSON.stringify(path.delimiter)}`,
          `eol: ${JSON.stringify(os.EOL)}`,
        ].join('\n'),
      )
    },
  }),
]

startServer({ name: 'geini-sysinfo', version: APP_VERSION || '0.0.0', tools })
