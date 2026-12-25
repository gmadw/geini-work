
// 任务记录的落盘：<cwd>/.geini/assistant/tasks/<id>.json。
// 与事项一样跟着工作区走、不进版本控制：它记录的是"这个工作区里某次派发做过什么"。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { restoreTaskRecord, serializeTaskRecord } from '../core/assistant/task-record.ts'

export function tasksRoot(cwd) {
  return path.join(path.resolve(cwd), '.geini', 'assistant', 'tasks')
}

function recordId(value) {
  return String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .toLowerCase()
}

function recordFile(cwd, id) {
  const safe = recordId(id)
  if (!safe) throw new Error(`任务 id「${id}」不能用作记录文件名：用字母、数字或 . _ -`)
  return path.join(tasksRoot(cwd), `${safe}.json`)
}

async function writeAtomic(file, text) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, text, 'utf8')
  await rename(temp, file)
}

export async function loadTaskRecord(cwd, id) {
  const file = recordFile(cwd, id)
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(`任务记录 ${path.basename(file)} 读不出来：${error.message}`)
  }
  try {
    return restoreTaskRecord(JSON.parse(text))
  } catch {
    // 记录坏了不该让派发失败：按"没有历史"处理，这次的对话会把它覆盖成新的。
    return null
  }
}

export async function saveTaskRecord(cwd, record) {
  const serialized = serializeTaskRecord(record)
  if (!serialized) return null
  const file = recordFile(cwd, serialized.id)
  await writeAtomic(file, JSON.stringify(serialized))
  return file
}
