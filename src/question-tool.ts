// 让模型把"方案有分歧"变成一道选择题：一次一题、2–4 个选项、恰好一个推荐项。
// 宿主固定追加「其他（自己输入）」，所以模型不需要也不应该自己写这一项。
// 声明为只读：plan 模式可用，也不会触发权限确认——问问题本身不改动任何东西。

import {
  QUESTION_LIMITS,
  normalizeAnswer,
  normalizeQuestion,
  renderQuestionResult,
} from '../core/question.ts'

export function createQuestionTool() {
  return {
    name: 'AskUserQuestion',
    readOnly: true,
    description:
      'Ask the user one question with 2–4 concrete options when a decision is genuinely theirs to make. ' +
      '一次只问一题；options 给 2–4 项，每项写 label（短名字）与 description（取舍代价）；' +
      '恰好一项标 recommended: true（不要把「推荐」写进 label，宿主会自己画推荐标记）；' +
      '不要自己写「其他」，宿主会固定提供「其他（自己输入）」。',
    input_schema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: `要用户决定的问题，一句话（不超过 ${QUESTION_LIMITS.maxQuestionChars} 字）`,
        },
        header: {
          type: 'string',
          description: `可选的短标签，用作面板标题（不超过 ${QUESTION_LIMITS.maxHeaderChars} 字）`,
        },
        options: {
          type: 'array',
          minItems: QUESTION_LIMITS.minOptions,
          maxItems: QUESTION_LIMITS.maxOptions,
          description: '2–4 个互不相同的可选方案，其中恰好一个标 recommended: true',
          items: {
            type: 'object',
            properties: {
              label: {
                type: 'string',
                description: `选项的短名字（不超过 ${QUESTION_LIMITS.maxLabelChars} 字）`,
              },
              description: {
                type: 'string',
                description: `选它意味着什么、代价在哪（不超过 ${QUESTION_LIMITS.maxDescriptionChars} 字）`,
              },
              recommended: {
                type: 'boolean',
                description: '是否推荐这一项；全部选项里恰好一个为 true',
              },
            },
            required: ['label'],
          },
        },
      },
      required: ['question', 'options'],
    },
    // 预检只守硬类型与根必填：选项条数（2–4 项）、label 非空/长度、恰好一个推荐、去重等领域规则交给
    // normalizeQuestion 返回带“怎么改”的领域错误（如 option_count 提示 2–4 项），不被通用 minItems 文案短路。
    inputPrecheckSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        header: { type: 'string' },
        options: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              description: { type: 'string' },
              recommended: { type: 'boolean' },
            },
          },
        },
      },
      required: ['question', 'options'],
    },
    async run(input, ctx) {
      const check: any = normalizeQuestion(input ?? {})
      if (!check.ok) throw new Error(`提问被拒绝（${check.reason}）：${check.hint}`)
      const question = check.question
      // 非交互宿主（--print、cron、子智能体）没有 askChoice：立刻返回"无人可问"，
      // 绝不挂起等待，也绝不替用户选推荐项。
      if (typeof ctx?.askChoice !== 'function') {
        return renderQuestionResult(question, { kind: 'unavailable', reason: 'non_interactive' })
      }
      const answer = await ctx.askChoice(question)
      // Agent 已经归一化过；这里再归一一次是幂等的，宿主直接传原始值时也不会漏。
      return renderQuestionResult(question, normalizeAnswer(question, answer))
    },
  }
}
