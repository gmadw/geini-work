#!/usr/bin/env node
// 把 geini 的 Markdown 记忆与会话记录单向镜像成 MCP server-memory 认识的
// 知识图谱 JSONL（每行一个 entity 或 relation）。
//
// 为什么必须转换而不能直接指过去：server-memory 的 MEMORY_FILE_PATH 只接受
// {"type":"entity",...} / {"type":"relation",...} 行，逐行 JSON.parse；
// geini 的 memory.md 是 "- [2026-12-01] 文本"，每一行都会解析失败被跳过。
// 更糟的是它保存时会把读不懂的行原样写回，而 geini 写记忆是 tmp+rename 整份
// 替换 —— 两边共用一个文件必然互相抹掉。所以只做单向导出，输出独立文件。
//
// 零依赖，只用 node: 内置模块。定时任务可用 `geini cron add --kind memory-mirror`。

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultMirrorOut, mirrorMemory } from '../src/memory-mirror.ts'

export function parseMirrorArgs(argv) {
  const options = {
    out: '',
    project: process.cwd(),
    memory: 'all',
    opencode: 'auto',
    sessionFiles: [],
    sessions: false,
    maxObs: 40,
    maxSessions: 10,
    keepExisting: true,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个值`)
      i += 1
      return value
    }
    switch (arg) {
      case '--out': options.out = next(); break
      case '--project': options.project = next(); break
      case '--memory': options.memory = next(); break
      case '--opencode': options.opencode = next(); break
      case '--session': options.sessionFiles.push(next()); break
      case '--sessions': options.sessions = true; break
      case '--max-obs': options.maxObs = Number(next()); break
      case '--max-sessions': options.maxSessions = Number(next()); break
      case '--keep-existing': options.keepExisting = true; break
      case '--replace': options.keepExisting = false; break
      case '--help': case '-h': options.help = true; break
      default: throw new Error(`未知参数 ${arg}（用 --help 查看用法）`)
    }
  }
  return options
}

const helpText = () => `用法：
  node scripts/memory-mirror.ts [选项]
  npm run memory:mirror -- [选项]

输出：
  --out <path>                   生成的 JSONL 路径（原子替换）；默认 ${defaultMirrorOut()}

来源：
  --memory <all|project|global|off>  geini 的 memory.md（含冷层），默认 all
  --project <dir>                项目工作目录，用来定位 <name>-<hash>，默认当前目录
  --opencode <path|auto|off>     合并 opencode 的知识图谱，默认 auto（存在则合并）
  --session <id|文件>            只导出某一个会话（可给文件路径，可重复）
  --sessions                     导出该项目最近的会话，数量由 --max-sessions 控制

限制：
  --max-obs <n>                  每个 entity 最多保留多少条 observation，默认 40
  --max-sessions <n>             --sessions 时最多导出几个会话，默认 10
  --keep-existing                （默认行为）在共享文件锁内读取最新图谱后合并写入，不抹掉 MCP memory 等并发写入的实体
  --replace                      显式整份替换目标文件内容（仅覆盖来源快照，会移除未包含在本次来源里的已有实体）

定时任务：
  geini cron add --schedule "daily 03:00" --kind memory-mirror [--out <path>]
  geini cron run <id>

示例：
  node scripts/memory-mirror.ts
  node scripts/memory-mirror.ts --out ~/.geini/memory-mcp.jsonl --sessions
`

export async function main(argv = process.argv.slice(2)) {
  const options = parseMirrorArgs(argv)
  if (options.help) {
    process.stdout.write(helpText())
    return 0
  }
  const result = await mirrorMemory({
    out: options.out || undefined,
    baseDir: process.cwd(),
    project: options.project,
    memory: options.memory,
    opencode: options.opencode,
    sessionFiles: options.sessionFiles,
    sessions: options.sessions,
    maxObs: options.maxObs,
    maxSessions: options.maxSessions,
    keepExisting: options.keepExisting,
  })
  process.stdout.write(`${result.notes.join('\n')}\n`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then(
    code => { process.exitCode = code },
    error => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
    },
  )
}