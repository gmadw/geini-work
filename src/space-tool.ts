
// 助理（Router）的事项工具：list / get / read / create / update / write。
// 只装在 Router 手上：执行 Agent 拿到的是任务简报里的摘录，不能自己改简报——
// 否则每个执行 Agent 都会按自己那一段的视角重写"下一步"，简报就没人信了。

import { SPACE_SECTIONS } from '../core/assistant/space.ts'
import { SpaceError, createSpace, listSpaces, readSpace, updateSpace, writeSpace } from './spaces.ts'

const MAX_ECHO = 4000

function workspaceOf(ctx) {
  const cwd = ctx?.assistant?.agent?.cwd ?? ctx?.cwd
  if (!cwd) throw new Error('当前上下文没有工作区路径：事项跟着工作区走，先进入一个有目录的会话')
  return cwd
}

function header(space) {
  const parts = [`${space.name}（${space.id}）`]
  if (space.goal) parts.push(`目标：${space.goal}`)
  if (space.projects?.length) parts.push(`项目：${space.projects.join('、')}`)
  if (space.updatedAt) parts.push(`更新：${new Date(Number(space.updatedAt)).toLocaleString()}`)
  return parts.join(' · ')
}

function clip(text, limit = MAX_ECHO) {
  const value = String(text ?? '')
  return value.length <= limit ? value : `${value.slice(0, limit)}\n[... 省略 ${value.length - limit} 字 ...]`
}

function sectionPreview(sections) {
  return SPACE_SECTIONS.map(name => {
    const text = String(sections?.[name] ?? '').trim()
    return `- ${name}：${text ? text.split(/\r?\n/)[0].slice(0, 60) : '(空)'}`
  }).join('\n')
}

export function createSpaceTool() {
  return {
    name: 'Space',
    readOnly: false,
    description:
      '事项（space）是跨任务存活的工作单位：一个事项有名称、目标、关联项目和一份七分区简报（最新进展 / 推进建议 / 约定 / 已定事项 / 进展 / 待定问题 / 下一步）。' +
      '派发前用 get 看清这件事推进到哪了；用户定下跨任务的决定、或任务回报带来结论时，用 read 拿 revision 再 write。' +
      'write 必须带最新的 revision：过期会被拒绝并回传当前内容，在那一版上合并后重写。',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'read', 'create', 'update', 'write'] },
        space: { type: 'string', description: '事项名称或 id；get / read / update / write 必填' },
        name: { type: 'string', description: 'create 必填；update 可改名（60 字以内）' },
        goal: { type: 'string', description: '这件事要达成什么' },
        projects: { type: 'array', items: { type: 'string' }, description: '关联的项目名（路由表里的名字）' },
        sections: {
          type: 'object',
          description: `局部写入：只传要改的分区，键必须是 ${SPACE_SECTIONS.join('、')} 之一；没传的分区保持原样`,
          additionalProperties: { type: 'string' },
        },
        revision: { type: 'string', description: 'read 返回的 revision；第一次写新简报可以不传' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const cwd = workspaceOf(ctx)
      const action = String(input?.action ?? '').trim()
      try {
        if (action === 'list') {
          const spaces = await listSpaces(cwd)
          if (spaces.length === 0) {
            return '还没有事项。要建就用 action: "create"（名称 + 目标），再往里派任务。'
          }
          return ['## 事项', ...spaces.map(space => `- ${header(space)}`)].join('\n')
        }
        if (action === 'get') {
          const { space, sections, revision } = await readSpace(cwd, input?.space)
          return [`## ${header(space)}`, `revision：${revision}`, sectionPreview(sections)].join('\n')
        }
        if (action === 'read') {
          const { space, context, revision } = await readSpace(cwd, input?.space)
          return [
            `## ${header(space)}`,
            `revision：${revision}`,
            '',
            context.trim() || '(简报还是空的：现在是写「最新进展」与「下一步」的最好时机)',
            '',
            '要改就带上上面的 revision 调 action: "write"，只传要改的分区。',
          ].join('\n')
        }
        if (action === 'create') {
          const space = await createSpace(cwd, {
            name: input?.name,
            goal: input?.goal,
            projects: input?.projects,
          })
          return `已建事项「${space.name}」（${space.id}）。现在可以用 action: "write" 写第一版简报。`
        }
        if (action === 'update') {
          const space = await updateSpace(cwd, input?.space, {
            name: input?.name,
            goal: input?.goal,
            projects: input?.projects,
          })
          return `已更新事项：${header(space)}`
        }
        if (action === 'write') {
          const result = await writeSpace(cwd, input?.space, {
            sections: input?.sections,
            revision: input?.revision,
          })
          const changed = Object.keys(input?.sections ?? {})
          return [
            `已写入「${result.space.name}」：${changed.join('、') || '(没有分区变化)'}`,
            `新 revision：${result.revision}`,
            '用户可见的分区只有「最新进展」和「推进建议」，其余是给执行 Agent 看的。',
          ].join('\n')
        }
        throw new Error(`未知的 action "${action}"：可用 list / get / read / create / update / write`)
      } catch (error) {
        if (!(error instanceof SpaceError)) throw error
        // 冲突要以"没写成"的形式回给模型（is_error），并把"现在这一版"一起带回去：
        // 拿着它合并后重写，而不是重新 read 一次再撞一次。
        if (error.code === 'space_conflict') {
          throw new Error(
            [
              `SPACE_CONTEXT_CONFLICT：${error.message}。`,
              `当前 revision：${error.detail?.revision}`,
              '',
              clip(error.detail?.currentText),
              '',
              '把用户的修改合并进你要写的内容，带上这个 revision 再写一次；不要直接覆盖。',
            ].join('\n'),
          )
        }
        throw new Error(error.message)
      }
    },
  }
}
