// F005 第 1 层：DataMap 产物缓存、签名与工具定义（扫描/遍历在 ./data-survey.ts，纯渲染在 ../core/data-map.ts）。
// 只把“地图”写进产物与上下文，数据本身留在磁盘；全量地图落盘供 file="dN" 回读详情。

import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { estimateTokens } from '../core/compact.ts'
import {
  DATA_MAP_DEFAULTS,
  DATA_MAP_VERSION,
  buildDataMapEntry,
  renderDataMap,
  renderFileDetail,
} from '../core/data-map.ts'
import { resolveWorkingMemory, WORKING_MEMORY_TIERS } from '../core/working-memory.ts'
import { atomicWriteJson, queueFileOperation } from './atomic-json.ts'
import { collectSurveyFiles, profileDataFile, resolveWorkspaceDataReadPath, toPosix } from './data-survey.ts'

const lastMapsByScope = new Map<string, any>()

function scopeKeyFor(cwd, artifactsDir) {
  return `${path.resolve(cwd)}|${artifactsDir ? path.resolve(artifactsDir) : ''}`
}

function positiveCap(value, fallback, upper) {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n > 0 ? Math.min(upper, n) : fallback
}

async function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 文件缺失或损坏都按“没有缓存/详情”处理，由调用方回退到重扫或内存地图。
    return fallback
  }
}

export async function surveyDataMap({
  cwd = '.',
  path: targetPath = '.',
  glob = null,
  refresh = false,
  artifactsDir = null,
  readRoots = null,
  subDirs = [],
  logLedger = null,
  sampleLines = DATA_MAP_DEFAULTS.sampleLines,
  maxFiles = DATA_MAP_DEFAULTS.maxFiles,
  dataMapTokens = null,
  detail = 'brief',
}: any = {}) {
  const sampleCount = positiveCap(sampleLines, DATA_MAP_DEFAULTS.sampleLines, 200)
  const fileCap = positiveCap(maxFiles, DATA_MAP_DEFAULTS.maxFiles, 2000)
  const { full: targetFull, cwdAbs } = await resolveWorkspaceDataReadPath(cwd, subDirs, readRoots, targetPath || '.', 'DataMap')

  let targetStat
  try {
    targetStat = await stat(targetFull)
  } catch {
    throw new Error(`DataMap 找不到目标路径 "${targetPath}"（解析为 ${targetFull}）：请确认路径存在，先用 Glob/LS 查看目录。`)
  }
  const isDir = targetStat.isDirectory()
  const collected = await collectSurveyFiles(targetFull, isDir, glob, cwdAbs, fileCap, artifactsDir)

  const fileMeta = []
  for (const file of collected.files) {
    try {
      const info = await stat(file)
      fileMeta.push({
        full: file,
        relToBase: toPosix(path.relative(collected.baseDir, file)),
        relToCwd: toPosix(path.relative(cwdAbs, file)),
        size: info.size,
        mtimeMs: info.mtimeMs,
      })
    } catch {
      // 扫描途中被删掉的临时文件跳过，不让单个瞬态文件毁掉整张地图。
    }
  }

  const relList = fileMeta.map(item => item.relToBase).join(',')
  const sigParts = fileMeta.map(item => `${item.relToBase}:${item.size}:${item.mtimeMs}`).join(',')
  const targetKey = toPosix(String(targetPath || '.'))
  const signature = createHash('sha256').update(`${targetKey}|${relList}|${sigParts}`).digest('hex')
  const id = `dm-${signature.slice(0, 8)}`
  const parsedBudget = Number(dataMapTokens)
  const budget = Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : WORKING_MEMORY_TIERS.standard.dataMapTokens
  const scopeKey = scopeKeyFor(cwdAbs, artifactsDir)
  const indexFile = artifactsDir ? path.join(artifactsDir, 'data-map-index.json') : null

  const emit = (map, artifactPath, cached) => {
    const text = renderDataMap(map, {
      maxTokens: budget,
      maxColumnsShown: detail === 'full' ? 24 : DATA_MAP_DEFAULTS.maxColumnsShown,
    })
    const payload = {
      files: map.totals.files,
      bytes: map.totals.bytes,
      lines: map.totals.lines,
      tokens: estimateTokens(text),
      handle: map.id,
      cached,
      truncated: map.truncated === true,
    }
    const logged = typeof logLedger === 'function' ? Promise.resolve(logLedger('data_map', payload)) : Promise.resolve()
    return logged.then(() => ({ id: map.id, map, text, artifactPath, cached }))
  }

  if (artifactsDir && indexFile && refresh !== true) {
    const cachedResult = await queueFileOperation(indexFile, async () => {
      const index = await readJsonSafe(indexFile, {})
      const hit = index?.[targetFull]
      if (!hit || hit.signature !== signature || !hit.id) return null
      const file = path.join(artifactsDir, `data-map-${hit.id}.json`)
      const map = await readJsonSafe(file, null)
      return map && Array.isArray(map.entries) ? { map, file } : null
    })
    if (cachedResult) {
      lastMapsByScope.set(scopeKey, { id: cachedResult.map.id, artifactPath: cachedResult.file, map: cachedResult.map })
      return emit(cachedResult.map, cachedResult.file, true)
    }
  }

  const entries = []
  const batchSize = 8
  for (let start = 0; start < fileMeta.length; start += batchSize) {
    const batch = fileMeta.slice(start, start + batchSize)
    const profiles = await Promise.all(batch.map(item => profileDataFile(item.full, item.size, sampleCount)))
    profiles.forEach((profile, offset) => {
      const meta = batch[offset]
      const entry = buildDataMapEntry(entries.length + 1, meta.relToBase, profile)
      if (!meta.relToCwd.startsWith('..')) entry.path = meta.relToCwd
      entries.push(entry)
    })
  }

  const totalBytes = entries.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
  const knownLines = entries.filter(item => typeof item.lines === 'number').map(item => item.lines)
  const map: any = {
    version: DATA_MAP_VERSION,
    id,
    target: targetKey,
    entries,
    totals: {
      files: entries.length,
      bytes: totalBytes,
      lines: knownLines.reduce((sum, n) => sum + n, 0),
      linesCapped: entries.some(item => item.linesCapped || (item.lines === null && !item.binary)),
    },
    truncated: collected.truncated,
    filesScanned: collected.filesScanned,
    scannedAt: new Date().toISOString(),
  }

  let artifactPath: string | null = null
  if (artifactsDir) {
    const targetFile = path.join(artifactsDir, `data-map-${id}.json`)
    try {
      await atomicWriteJson(targetFile, map)
      if (indexFile) {
        await queueFileOperation(indexFile, async () => {
          const current = await readJsonSafe(indexFile, {})
          const next = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {}
          next[targetFull] = { id, signature }
          await atomicWriteJson(indexFile, next)
        })
      }
      artifactPath = targetFile
    } catch {
      // 产物目录只读/写盘失败时降级为纯内存地图返回，不阻断本次勘察。
      artifactPath = null
    }
  }
  lastMapsByScope.set(scopeKey, { id, artifactPath, map })
  return emit(map, artifactPath, false)
}

async function loadMapForDetail(cwd, artifactsDir) {
  const remembered = lastMapsByScope.get(scopeKeyFor(cwd, artifactsDir))
  if (artifactsDir) {
    if (remembered?.artifactPath) {
      const fromDisk = await readJsonSafe(remembered.artifactPath, null)
      if (fromDisk?.entries) return { map: fromDisk, mapId: fromDisk.id }
    }
    try {
      const names = (await readdir(artifactsDir)).filter(name => /^data-map-dm-[0-9a-f]{8}\.json$/.test(name))
      const withStat = await Promise.all(names.map(async name => {
        const file = path.join(artifactsDir, name)
        try {
          const info = await stat(file)
          return { file, mtimeMs: info.mtimeMs }
        } catch {
          // 扫描产物目录时文件可能被清理/替换：单个条目 stat 失败就跳过，不让详情回读整体失败。
          return null
        }
      }))
      const newest = withStat.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
      if (newest) {
        const map = await readJsonSafe(newest.file, null)
        if (map?.entries) return { map, mapId: map.id }
      }
    } catch {
      // 产物目录不可读时继续回退内存里的最近地图。
    }
  }
  return remembered ? { map: remembered.map, mapId: remembered.id } : { map: null, mapId: 'dm-未知' }
}

export function createDataMapTool() {
  return {
    name: 'DataMap',
    readOnly: true,
    description:
      '生成/查看数据地图（确定性脚本，不调模型）：文件清单、行数/行数上限、CSV/TSV/JSONL 列名与类型、时间范围、日志级别统计。数据本身不进上下文；取数用 TableQuery / Grep / Read(offset,limit)。',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要勘察的文件或目录路径（默认当前工作区根目录 .）' },
        glob: { type: 'string', description: '按相对路径过滤文件的 glob（如 **/*.csv）' },
        detail: { type: 'string', enum: ['brief', 'full'], description: 'brief 简要清单；full 每条展示更多列名（均受 token 预算截断）' },
        file: { type: 'string', description: '地图条目 id（如 d1）：查看该文件的列类型/可空/样例与样例行详情' },
        refresh: { type: 'boolean', description: '为 true 时忽略缓存强制重新扫描' },
      },
    },
    async run(input: any = {}, ctx: any = {}) {
      const knobs = ctx?.workingMemoryKnobs ?? resolveWorkingMemory(ctx?.config).knobs ?? WORKING_MEMORY_TIERS.standard
      const cwd = ctx?.cwd ?? '.'
      const artifactsDir = ctx?.artifactsDir ?? null
      if (input?.file !== undefined && input?.file !== null && String(input.file).trim() !== '') {
        const wanted = String(input.file).trim()
        const { map, mapId } = await loadMapForDetail(cwd, artifactsDir)
        const entry = map?.entries?.find(item => item.id === wanted)
        if (!entry) {
          throw new Error(`数据地图 ${mapId} 里没有 ${wanted}：先调用 DataMap(path=…) 重新生成`)
        }
        return renderFileDetail(entry, { maxTokens: knobs.dataMapTokens })
      }

      const result = await surveyDataMap({
        cwd,
        path: input?.path ?? '.',
        glob: input?.glob,
        refresh: input?.refresh === true,
        artifactsDir,
        readRoots: ctx?.readRoots ?? ctx?.workspaceBoundary?.readRoots ?? null,
        subDirs: ctx?.subDirs ?? [],
        logLedger: ctx?.logLedger ?? null,
        dataMapTokens: knobs.dataMapTokens,
        detail: input?.detail === 'full' ? 'full' : 'brief',
      })
      if (typeof ctx?.noteFact === 'function') {
        await ctx.noteFact({
          kind: 'data_map',
          text: '数据地图 ' + result.id + '：' + result.map.totals.files + ' 文件 / ' + result.map.totals.lines + ' 行',
        })
      }
      return result.text
    },
  }
}
