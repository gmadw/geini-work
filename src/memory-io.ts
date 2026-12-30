// 记忆文件的底层 IO 与跨进程事务原语：
// - writeMemoryFile 走 writeAtomicFile（临时文件 + rename + Windows EPERM/EBUSY/EACCES 有界退避重试，失败清临时文件）。
// - withMemoryLock / withMemoryLocks / mutateMemoryTx 同时持有进程内有序队列与跨进程文件锁（<文件>.lock）：
//   进程内先按全局字典序串行化，再在同一临界区内获取跨进程锁，避免同进程异步任务互相排队等对方持有的 OS 锁。
// - 事务句柄 tx 显式传递，不在隐式上下文里共享锁所有权：同一 tx 内所有操作串行执行且不得越出预声明的文件锁集合。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { geiniPath, projectStateDir } from './config.ts'
import { normalizeScope } from '../core/memory.ts'
import { canonicalLockPath, lockFileFor, withFileLocks } from './file-lock.ts'
import { writeAtomicFile } from './atomic-write.ts'

const MEMORY_NAME = 'memory.md'
const COLD_NAME = 'memory.cold.md'
const localQueues = new Map<string, Promise<void>>()
const lockContext = new AsyncLocalStorage<any>()

export const projectMemoryFile = cwd => path.join(projectStateDir(cwd), MEMORY_NAME)
export const globalMemoryFile = () => geiniPath(MEMORY_NAME)
export const projectColdMemoryFile = cwd => path.join(projectStateDir(cwd), COLD_NAME)
export const globalColdMemoryFile = () => geiniPath(COLD_NAME)

export function memoryFileFor(cwd, scope) {
  return normalizeScope(scope) === 'global' ? globalMemoryFile() : projectMemoryFile(cwd)
}

export function coldMemoryFileFor(cwd, scope) {
  return normalizeScope(scope) === 'global' ? globalColdMemoryFile() : projectColdMemoryFile(cwd)
}

export async function readMemoryText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error(
      `读取记忆文件失败：${file}。请确认文件存在且当前用户有读权限，或修复/删除损坏的文件后重试。`,
      { cause: error },
    )
  }
}

export async function writeMemoryFile(file, content, { tx }: any = {}) {
  if (tx && !tx._coversFile(file)) throw new Error(`记忆事务未声明文件锁，拒绝越界写入：${file}`)
  return writeAtomicFile(file, content)
}

function normalizeFileList(files) {
  const unique = new Map()
  for (const item of Array.isArray(files) ? files : [files]) {
    if (!item) continue
    const full = path.resolve(String(item))
    unique.set(canonicalLockPath(full), full)
  }
  // 按规范化数据文件路径字典序固定顺序，锁文件路径是它的纯函数，顺序完全一致。
  return [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, full]) => full)
}

// 批次内所有键在调用瞬间同步登记同一个完成信号占位，所有前序占位全部完成才放行临界区。
// 这样多键事务不会在逐键 .then 链的微任务间隙里被后来的单键调用插队（FIFO 严格按同步调用顺序）。
function reserveLocalBatch(keys) {
  const prevPromises = keys.map(key => {
    const prev = localQueues.get(key) ?? Promise.resolve()
    return prev.then(() => undefined, () => undefined)
  })
  let markBatchDone = () => {}
  const batchDone = new Promise<void>(resolve => { markBatchDone = resolve })

  // 同步为每个键换上本批次的占位 Promise：后续任何同步发起的单键/多键调用都会排在它后面。
  for (const key of keys) {
    localQueues.set(key, batchDone)
  }

  const runBody = async operation => {
    await Promise.all(prevPromises)
    try {
      return await operation()
    } finally {
      markBatchDone()
      for (const key of keys) {
        if (localQueues.get(key) === batchDone) localQueues.delete(key)
      }
    }
  }
  return { runBody }
}

function createTxContext(dataFiles, lockPaths): any {
  const canonicalLockSet = new Set(lockPaths.map(item => canonicalLockPath(item)))
  const covers = dataFiles.map(file => canonicalLockPath(lockFileFor(file)))
  const coversSet = new Set(covers)
  let chain = Promise.resolve()
  const tx = {
    lockPaths: [...lockPaths],
    _coversFile(file) {
      return coversSet.has(canonicalLockPath(lockFileFor(file)))
    },
    assertCovers(files) {
      for (const file of files) {
        if (!coversSet.has(canonicalLockPath(lockFileFor(file)))) {
          throw new Error(
            `记忆事务句柄未声明文件锁：${file}。` +
              `发起事务时必须在文件清单里一次性声明所有会写入的文件（当前声明：${dataFiles.join('、')}）。`,
          )
        }
      }
    },
    run(fn) {
      const current = lockContext.getStore()
      // 已在同一 tx 的某个子任务内部顺序调用（inTask=true）时直接执行，不能再往自己所在的 chain 尾部排（自死锁）；
      // 外层 mutator 编排体（inTask=false）里发起的多个子任务（含 Promise.all）一律进 chain 严格串行。
      if (current?.tx === tx && current?.inTask === true) {
        return Promise.resolve().then(() => lockContext.run({ tx, inTask: true }, fn))
      }
      const next = chain.then(() => lockContext.run({ tx, inTask: true }, fn))
      chain = next.then(() => undefined, () => undefined)
      return next
    },
    _coverAll: canonicalLockSet,
  }
  return tx
}

// 复合事务入口：files 是所有会读-改-写的数据文件列表，一次按全序拿齐锁后执行 mutator(tx)。
// 临界区内所有子操作都必须传 { tx }，防止同进程重入同一锁造成自死锁。
export async function mutateMemoryTx(files, mutator, { lockOptions, tx }: any = {}) {
  if (tx) {
    tx.assertCovers(Array.isArray(files) ? files : [files])
    return tx.run(() => mutator(tx))
  }
  const store = lockContext.getStore()
  if (store?.tx) {
    throw new Error(
      '已处于记忆事务临界区内，禁止在未传 tx 的情况下新开事务（会造成锁重入死锁）。' +
        '请将内部 addMemory / recordEvidence / forgetText 等调用改为传入外层提供的 { tx }。',
    )
  }
  const dataFiles = normalizeFileList(files)
  const lockPaths = dataFiles.map(lockFileFor)
  const localKeys = dataFiles.map(file => canonicalLockPath(lockFileFor(file)))
  const reservation = reserveLocalBatch(localKeys)
  return reservation.runBody(() =>
    withFileLocks(lockPaths, () => {
      const innerTx = createTxContext(dataFiles, lockPaths)
      // 外层编排体本身不进 tx.chain，子任务通过 tx.run 在其上排队，避免外层 await 排在自身之后的子任务。
      return lockContext.run({ tx: innerTx, inTask: false }, () => mutator(innerTx))
    }, lockOptions))
}

// 多文件复合临界区的简洁别名：语义等同 mutateMemoryTx，方便按直觉阅读。
export const withMemoryLocks = (files, operation, options: any = {}) => mutateMemoryTx(files, operation, options)

// 单文件写锁（兼容历史调用签名）：不嵌套调用其它带锁函数；复合写请改用 withMemoryLocks + { tx }。
export function withMemoryLock(file, operation, { tx, lockOptions, extraFiles = [] }: any = {}) {
  if (tx) {
    const files = [file, ...extraFiles]
    tx.assertCovers(files)
    return tx.run(() => operation(tx))
  }
  const files = [file, ...extraFiles]
  return mutateMemoryTx(files, innerTx => operation(innerTx), { lockOptions })
}
