// 记忆图谱存储：读写 MCP server-memory 兼容的 JSONL，保留无法解析的行，
// 变更通过同目录锁与原子替换串行化，避免多个 geini 会话共用文件时互相覆盖。
// 零依赖，只用 node: 内置模块与本仓库路径解析。

import { access, chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { withFileLock } from './file-lock.mts'

export { withFileLock } from './file-lock.mts'

const relationKey = relation => `${relation.from}\u0000${relation.to}\u0000${relation.relationType}`

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// 与 src/config.ts 的目录优先级一致：GEINI_CONFIG_FILE > GEINI_HOME > ~/.geini。
export function resolveMemoryFile(env = process.env, cwd = process.cwd()) {
  const override = String(env.MEMORY_FILE_PATH ?? '').trim()
  if (override) {
    const expanded = override === '~'
      ? homedir()
      : override.startsWith('~/') || override.startsWith('~\\') ? path.join(homedir(), override.slice(2)) : override
    return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded)
  }
  const configDir = env.GEINI_CONFIG_FILE
    ? path.dirname(path.resolve(env.GEINI_CONFIG_FILE))
    : path.resolve(env.GEINI_HOME || path.join(homedir(), '.geini'))
  return path.join(configDir, 'memory-mcp.jsonl')
}

function normalizeEntity(value) {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.entityType !== 'string' ||
    !Array.isArray(value.observations) || value.observations.some(item => typeof item !== 'string')) return null
  return { name: value.name, entityType: value.entityType, observations: [...value.observations] }
}

function normalizeRelation(value) {
  if (!isRecord(value) || typeof value.from !== 'string' || typeof value.to !== 'string' ||
    typeof value.relationType !== 'string') return null
  return { from: value.from, to: value.to, relationType: value.relationType }
}

function entityList(value) {
  if (!Array.isArray(value)) throw new Error('参数 "entities" 必须是数组')
  return value.map((item, index) => {
    const entity = normalizeEntity(item)
    if (!entity) throw new Error(`entities[${index}] 需要字符串 name、entityType 和字符串数组 observations`)
    return entity
  })
}

function relationList(value) {
  if (!Array.isArray(value)) throw new Error('参数 "relations" 必须是数组')
  return value.map((item, index) => {
    const relation = normalizeRelation(item)
    if (!relation) throw new Error(`relations[${index}] 需要字符串 from、to、relationType`)
    return relation
  })
}

function observationList(value) {
  if (!Array.isArray(value)) throw new Error('参数 "observations" 必须是数组')
  return value.map((item, index) => {
    const valid = isRecord(item) && typeof item.entityName === 'string' && Array.isArray(item.contents) &&
      item.contents.every(content => typeof content === 'string')
    if (!valid) throw new Error(`observations[${index}] 需要 entityName 字符串与 contents 字符串数组`)
    return { entityName: item.entityName, contents: [...item.contents] }
  })
}

function deletionList(value) {
  if (!Array.isArray(value)) throw new Error('参数 "deletions" 必须是数组')
  return value.map((item, index) => {
    const valid = isRecord(item) && typeof item.entityName === 'string' && Array.isArray(item.observations) &&
      item.observations.every(observation => typeof observation === 'string')
    if (!valid) throw new Error(`deletions[${index}] 需要 entityName 字符串与 observations 字符串数组`)
    return { entityName: item.entityName, observations: [...item.observations] }
  })
}

function nameList(value, label) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`参数 "${label}" 必须是字符串数组`)
  }
  return [...value]
}

export async function loadGraphState(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { graph: { entities: [], relations: [] }, unreadable: [] }
    throw new Error(`读取记忆图谱失败：${file}（${error.message}）`, { cause: error })
  }
  const graph = { entities: [], relations: [] }
  const unreadable = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let item
    try {
      item = JSON.parse(line)
    } catch {
      unreadable.push(line)
      continue
    }
    if (item?.type === 'entity') {
      const entity = normalizeEntity(item)
      if (entity) graph.entities.push(entity)
      else unreadable.push(line)
    } else if (item?.type === 'relation') {
      const relation = normalizeRelation(item)
      if (relation) graph.relations.push(relation)
      else unreadable.push(line)
    } else {
      unreadable.push(line)
    }
  }
  return { graph, unreadable }
}

export function serializeGraphState(graph, unreadable = []) {
  const lines = [
    ...graph.entities.map(entity => JSON.stringify({
      type: 'entity', name: entity.name, entityType: entity.entityType, observations: entity.observations,
    })),
    ...graph.relations.map(relation => JSON.stringify({
      type: 'relation', from: relation.from, to: relation.to, relationType: relation.relationType,
    })),
    ...unreadable,
  ]
  return lines.length ? `${lines.join('\n')}\n` : ''
}

async function saveGraphState(file, graph, unreadable) {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  let mode
  try {
    await access(file, constants.W_OK)
    mode = (await stat(file)).mode & 0o777
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new Error(`记忆图谱不可写：${file}（${error.message}）`, { cause: error })
  }
  const temp = path.join(dir, `${path.basename(file)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`)
  try {
    const content = serializeGraphState(graph, unreadable)
    await writeFile(temp, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
    if (mode !== undefined) await chmod(temp, mode)
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {
      // 清理临时文件失败不能掩盖真正导致写入失败的原始错误。
    })
    throw new Error(`写入记忆图谱失败：${file}（${error.message}）`, { cause: error })
  }
}

export class MemoryGraphStore {
  declare file: any
  declare lockOptions: any
  declare queue: any

  constructor(file, lockOptions = {}) {
    if (!file) throw new Error('记忆图谱路径不能为空')
    this.file = file
    this.lockOptions = lockOptions
    this.queue = Promise.resolve()
  }

  withLock(operation) {
    const run = () => withFileLock(`${this.file}.lock`, operation, this.lockOptions)
    const result = this.queue.then(run, run)
    this.queue = result.then(() => {}, () => {})
    return result
  }

  async readGraph() {
    return (await loadGraphState(this.file)).graph
  }

  async createEntities(entities) {
    const next = entityList(entities)
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      const names = new Set(graph.entities.map(entity => entity.name))
      const created = []
      for (const entity of next) {
        if (names.has(entity.name)) continue
        names.add(entity.name)
        created.push(entity)
      }
      graph.entities.push(...created)
      await saveGraphState(this.file, graph, unreadable)
      return created
    })
  }

  async createRelations(relations) {
    const next = relationList(relations)
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      const entityNames = new Set(graph.entities.map(entity => entity.name))
      for (const relation of next) {
        if (!entityNames.has(relation.from)) throw new Error(`Entity with name ${relation.from} not found`)
        if (!entityNames.has(relation.to)) throw new Error(`Entity with name ${relation.to} not found`)
      }
      const keys = new Set(graph.relations.map(relationKey))
      const created = []
      for (const relation of next) {
        const key = relationKey(relation)
        if (keys.has(key)) continue
        keys.add(key)
        created.push(relation)
      }
      graph.relations.push(...created)
      await saveGraphState(this.file, graph, unreadable)
      return created
    })
  }

  async addObservations(observations) {
    const next = observationList(observations)
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      const results = []
      for (const item of next) {
        const entity = graph.entities.find(candidate => candidate.name === item.entityName)
        if (!entity) throw new Error(`Entity with name ${item.entityName} not found`)
        const addedObservations = []
        for (const content of item.contents) {
          if (entity.observations.includes(content)) continue
          entity.observations.push(content)
          addedObservations.push(content)
        }
        results.push({ entityName: item.entityName, addedObservations })
      }
      await saveGraphState(this.file, graph, unreadable)
      return results
    })
  }

  async deleteEntities(entityNames) {
    const names = nameList(entityNames, 'entityNames')
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      const present = new Set(graph.entities.map(entity => entity.name))
      const deleted = names.filter(name => present.has(name))
      const notFound = names.filter(name => !present.has(name))
      const doomed = new Set(names)
      graph.entities = graph.entities.filter(entity => !doomed.has(entity.name))
      graph.relations = graph.relations.filter(relation => !doomed.has(relation.from) && !doomed.has(relation.to))
      await saveGraphState(this.file, graph, unreadable)
      return { deleted, notFound }
    })
  }

  async deleteObservations(deletions) {
    const next = deletionList(deletions)
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      let deletedCount = 0
      const missingEntities = []
      for (const item of next) {
        const entity = graph.entities.find(candidate => candidate.name === item.entityName)
        if (!entity) {
          missingEntities.push(item.entityName)
          continue
        }
        const before = entity.observations.length
        entity.observations = entity.observations.filter(observation => !item.observations.includes(observation))
        deletedCount += before - entity.observations.length
      }
      await saveGraphState(this.file, graph, unreadable)
      return { deletedCount, missingEntities }
    })
  }

  async deleteRelations(relations) {
    const next = relationList(relations)
    return this.withLock(async () => {
      const { graph, unreadable } = await loadGraphState(this.file)
      const before = graph.relations.length
      const doomed = new Set(next.map(relationKey))
      graph.relations = graph.relations.filter(relation => !doomed.has(relationKey(relation)))
      await saveGraphState(this.file, graph, unreadable)
      return { deletedCount: before - graph.relations.length }
    })
  }

  async searchNodes(query) {
    const needle = String(query ?? '').toLowerCase()
    const graph = await this.readGraph()
    const entities = graph.entities.filter(entity =>
      entity.name.toLowerCase().includes(needle) ||
      entity.entityType.toLowerCase().includes(needle) ||
      entity.observations.some(observation => observation.toLowerCase().includes(needle)))
    const names = new Set(entities.map(entity => entity.name))
    const relations = graph.relations.filter(relation => names.has(relation.from) || names.has(relation.to))
    return { entities, relations }
  }

  async openNodes(names) {
    const wanted = new Set(nameList(names, 'names'))
    const graph = await this.readGraph()
    const entities = graph.entities.filter(entity => wanted.has(entity.name))
    const present = new Set(entities.map(entity => entity.name))
    const relations = graph.relations.filter(relation => present.has(relation.from) || present.has(relation.to))
    return { entities, relations }
  }
}