
// 遗忘墓碑的落盘：与 memory.md 同目录的 forgotten.md，项目与全局各自一份。
// 删除记忆时写墓碑；写入记忆前先查两份墓碑——用户删过的东西不该靠"换个说法"再回来。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath, projectStateDir } from './config.ts'
import { normalizeScope } from '../core/memory.ts'
import { addTombstone, findTombstone, parseForgotten, removeTombstone, serializeForgotten } from '../core/insights/tombstone.ts'
import { withMemoryLock } from './memory-io.ts'
import { writeAtomicFile } from './atomic-write.ts'

const FILE = 'forgotten.md'

export function forgottenFile(cwd, scope = 'project') {
  return normalizeScope(scope) === 'global' ? geiniPath(FILE) : path.join(projectStateDir(cwd), FILE)
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw new Error(`读不出遗忘清单 ${file}：${error.message}`)
  }
}

async function writeAtomic(file, text) {
  await writeAtomicFile(file, text)
}

export async function loadForgotten(cwd, scope = 'project') {
  return parseForgotten(await readText(forgottenFile(cwd, scope)))
}

// 两个作用域合起来查：在项目里删掉的东西，换个工作区也不该立刻冒回来。
export async function loadAllForgotten(cwd) {
  const [project, global] = await Promise.all([loadForgotten(cwd, 'project'), loadForgotten(cwd, 'global')])
  return [
    ...project.map(entry => ({ ...entry, scope: 'project' })),
    ...global.map(entry => ({ ...entry, scope: 'global' })),
  ]
}

export async function forgetText(cwd, text, { scope = 'project', date = '', tx }: any = {}) {
  const target = normalizeScope(scope)
  const file = forgottenFile(cwd, target)
  return withMemoryLock(file, async () => {
    // 锁内重读：防止两个进程同时忘不同条目时后写覆盖先写。
    const entries = await loadForgotten(cwd, target)
    const added = addTombstone(entries, text, { date })
    if (added.added) await writeAtomic(file, serializeForgotten(added.entries))
    return { scope: target, added: added.added, entries: added.entries }
  }, { tx })
}

export async function findForgotten(cwd, text) {
  const entries = await loadAllForgotten(cwd)
  return findTombstone(text, entries) ?? null
}

export async function listForgotten(cwd) {
  return loadAllForgotten(cwd)
}

export async function unforget(cwd, index, { scope = 'project', tx }: any = {}) {
  const target = normalizeScope(scope)
  const file = forgottenFile(cwd, target)
  return withMemoryLock(file, async () => {
    const entries = await loadForgotten(cwd, target)
    const { entries: next, removed } = removeTombstone(entries, index)
    if (!removed) {
      throw new Error(`遗忘清单第 ${index} 条不存在：${target === 'global' ? '全局' : '项目'}清单共 ${entries.length} 条`)
    }
    await writeAtomic(file, serializeForgotten(next))
    return removed
  }, { tx })
}
