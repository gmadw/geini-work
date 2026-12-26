// /subdirs 斜杠命令（TUI picker、交互 REPL 与脚本非交互模式共用）：
// - bare：非交互打印完整主目录/子目录清单与用法；有 choose 时打开循环选择器，可连续添加、逐个移除，Esc/完成退出；
// - add <目录...>：支持空格分隔多个路径、单双引号包裹含空格路径与 ~；按主目录解析相对路径，落盘并即时刷新 Agent；
// - remove <序号或目录...>：序号按最近一次显示的 1-based 列表解析，避免逐个删除时序号位移；
// - clear：清空全部子目录，主项目目录与磁盘文件不变。
import { registerPhrases, t } from '../core/i18n.ts'
import { MAX_SUB_DIRS } from '../core/workspace-roots.ts'
import { sameLocalPath, saveWorkspaceSubDirs, validateSubDirs } from './workspace-roots.ts'
import { resolveDirectory } from './workdir.ts'

const ADD_VALUE = '__subdirs_add__'
const DONE_VALUE = '__subdirs_done__'

const SUBDIRS_PHRASES = {
  '主项目目录：{path}': 'Primary directory: {path}',
  '暂无子目录（只有主项目目录生效）。': 'No subdirectories yet (only the primary directory is active).',
  '子目录 {count}': 'Subdirs {count}',
  '用法：/subdirs [add <目录...>|remove <序号或目录...>|clear]；裸命令在交互终端打开选择器，路径支持引号与 ~。':
    'Usage: /subdirs [add <dir...>|remove <index-or-dir...>|clear]; bare /subdirs opens a picker in interactive terminals. Quotes and ~ supported.',
  '子目录管理（当前 {count} 个）': 'Subdirectories ({count} configured)',
  '+ 添加子目录…': '+ Add subdirectory…',
  '输入路径（可多个，空格分隔）': 'Enter path(s), space-separated',
  '移除：{path}': 'Remove: {path}',
  '仅移出工作区，不删除文件': 'Remove from workspace only; files are kept',
  '完成并退出': 'Done',
  '输入子目录路径（多个用空格分隔，可含引号）': 'Subdirectory path(s), space-separated (quotes supported)',
  '输入要移除的子目录序号或路径': 'Subdirectory number or path to remove',
  '子目录最多 {max} 个：请先移除不再需要的子目录': 'Up to {max} subdirectories allowed: remove unused ones first',
  '这些目录已全部在子目录列表中': 'All specified folders are already in subdirectories',
  '已添加 {added} 个子目录，当前共 {count} 个（已保存到当前工作区）':
    'Subdirectories added: {added}; total now {count} (saved to this workspace)',
  '未找到匹配的子目录：{input}': 'No matching subdirectory for: {input}',
  '已更新子目录，当前剩 {count} 个（已保存）': 'Subdirectories updated; {count} remaining (saved)',
  '已清空全部子目录（主项目目录不变，文件未改动）': 'Cleared all subdirectories (primary unchanged; no files modified)',
  '当前子目录 {count} 个 · 主项目目录：{path}': 'Subdirectories: {count} · Primary directory: {path}',
}

registerPhrases(SUBDIRS_PHRASES)

export function splitSubDirArgs(text) {
  const out = []
  for (const m of String(text ?? '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    const value = String(m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (value) out.push(value)
  }
  return out
}

export function formatSubDirsSummary(primary, subDirs) {
  const list = Array.isArray(subDirs) ? subDirs : []
  const lines = [t('主项目目录：{path}', { path: primary })]
  if (list.length) {
    lines.push(`${t('子目录 {count}', { count: list.length })}:`)
    list.forEach((dir, index) => lines.push(`  ${index + 1}. ${dir}`))
  } else {
    lines.push(t('暂无子目录（只有主项目目录生效）。'))
  }
  return lines.join('\n')
}

const usageText = () => t('用法：/subdirs [add <目录...>|remove <序号或目录...>|clear]；裸命令在交互终端打开选择器，路径支持引号与 ~。')

export async function handleSubDirsCommand(agent, rawArg, { output = () => {}, choose = null, readText = null, rl = null }: any = {}) {
  const currentList = () => (Array.isArray(agent.subDirs) ? [...agent.subDirs] : [])

  async function applyNext(next) {
    await saveWorkspaceSubDirs(agent.cwd, next)
    await agent.setSubDirs(next)
    return currentList()
  }

  async function promptInput(question) {
    if (typeof readText === 'function') return readText(question)
    if (rl && typeof rl.question === 'function') {
      return new Promise(resolve => rl.question(`${question} > `, resolve))
    }
    return null
  }

  async function doAdd(rawText) {
    const tokens = splitSubDirArgs(rawText)
    if (!tokens.length) return { text: usageText() }
    const resolvedInputs = tokens.map(token => resolveDirectory(agent.cwd, token))
    const validated = await validateSubDirs(agent.cwd, resolvedInputs)
    const next = currentList()
    let added = 0
    for (const dir of validated) {
      if (next.some(item => sameLocalPath(item, dir))) continue
      if (next.length >= MAX_SUB_DIRS) {
        throw new Error(t('子目录最多 {max} 个：请先移除不再需要的子目录', { max: MAX_SUB_DIRS }))
      }
      next.push(dir)
      added += 1
    }
    if (!added) return { text: t('这些目录已全部在子目录列表中') }
    await applyNext(next)
    return { text: t('已添加 {added} 个子目录，当前共 {count} 个（已保存到当前工作区）', { added, count: next.length }) }
  }

  async function doRemove(rawText) {
    const tokens = splitSubDirArgs(rawText)
    if (!tokens.length) return { text: usageText() }
    const snapshot = currentList()
    let next = snapshot
    const unmatched = []
    for (const token of tokens) {
      if (/^\d+$/.test(token)) {
        const index = Number(token)
        const target = index >= 1 && index <= snapshot.length ? snapshot[index - 1] : null
        if (!target || !next.some(item => sameLocalPath(item, target))) {
          unmatched.push(token)
          continue
        }
        next = next.filter(item => !sameLocalPath(item, target))
        continue
      }
      const target = resolveDirectory(agent.cwd, token)
      const before = next.length
      next = next.filter(item => !sameLocalPath(item, target))
      if (next.length === before) unmatched.push(token)
    }
    if (next.length === snapshot.length) {
      return { text: t('未找到匹配的子目录：{input}', { input: unmatched.join('、') }) }
    }
    await applyNext(next)
    const base = t('已更新子目录，当前剩 {count} 个（已保存）', { count: next.length })
    return { text: unmatched.length ? `${base} · ${t('未找到匹配的子目录：{input}', { input: unmatched.join('、') })}` : base }
  }

  try {
    const text = String(rawArg ?? '').trim()
    if (!text) {
      output(formatSubDirsSummary(agent.cwd, currentList()))
      if (typeof choose !== 'function') {
        output(usageText())
        return false
      }
      for (let step = 0; step < 100; step += 1) {
        const list = currentList()
        const items = [
          { value: ADD_VALUE, label: t('+ 添加子目录…'), description: t('输入路径（可多个，空格分隔）') },
          ...list.map(dir => ({
            value: dir,
            label: t('移除：{path}', { path: dir }),
            description: t('仅移出工作区，不删除文件'),
          })),
          { value: DONE_VALUE, label: t('完成并退出') },
        ]
        const picked = await choose(t('子目录管理（当前 {count} 个）', { count: list.length }), items)
        if (!picked || picked === DONE_VALUE) break
        if (picked === ADD_VALUE) {
          const input = await promptInput(t('输入子目录路径（多个用空格分隔，可含引号）'))
          if (input && String(input).trim()) {
            try {
              output('· ' + (await doAdd(String(input))).text)
            } catch (error) {
              output('· ' + error.message)
            }
          }
        } else {
          output('· ' + (await doRemove(String(picked))).text)
        }
      }
      output(t('当前子目录 {count} 个 · 主项目目录：{path}', { count: currentList().length, path: agent.cwd }))
      return false
    }

    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text)
    const verb = (match?.[1] ?? '').toLowerCase()
    const rest = match?.[2] ?? ''

    if (verb === 'list' || verb === 'ls') {
      output(formatSubDirsSummary(agent.cwd, currentList()))
      return false
    }
    if (verb === 'clear') {
      await applyNext([])
      output(t('已清空全部子目录（主项目目录不变，文件未改动）'))
      return false
    }
    if (verb === 'add') {
      let inputText = rest
      if (!splitSubDirArgs(inputText).length) {
        inputText = String((await promptInput(t('输入子目录路径（多个用空格分隔，可含引号）'))) ?? '')
      }
      output((await doAdd(inputText)).text)
      return false
    }
    if (verb === 'remove' || verb === 'rm') {
      let inputText = rest
      if (!splitSubDirArgs(inputText).length) {
        inputText = String((await promptInput(t('输入要移除的子目录序号或路径'))) ?? '')
      }
      output((await doRemove(inputText)).text)
      return false
    }
    // 省略 add 直接给路径时的友好缩写：/subdirs <目录...> 等价于 /subdirs add <目录...>。
    output((await doAdd(text)).text)
    return false
  } catch (error) {
    output(error.message)
    return false
  }
}
