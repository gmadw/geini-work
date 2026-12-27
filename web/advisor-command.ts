// Web 斜杠命令 /advisor 的纯逻辑：通过注入的 api / paintAdvisor / addNote 驱动，
// 不直接摸 DOM，方便在 verify 中直接做单测，也与顶栏顾问开关共用 /api/advisor 契约。
export async function runWebAdvisorCommand({ api, arg = '', paintAdvisor = (_info: any) => {}, addNote = (_note: any) => {} }) {
  const raw = String(arg ?? '').trim()
  const space = raw.search(/\s/)
  const verb = (space === -1 ? raw : raw.slice(0, space)).toLowerCase()
  const rest = space === -1 ? '' : raw.slice(space + 1).trim()
  const note = lines => addNote({ title: '/advisor', lines })

  try {
    const current = await api('/api/advisor')
    if (!raw) {
      note([
        { key: '状态', value: current.enabled ? '已开启' : '已关闭' },
        { key: '模型', value: current.modelName || '未配置' },
        { key: '用法', value: '/advisor on · /advisor off · /advisor model <模型登记名称>' },
      ])
      return
    }
    if (verb === 'on' || verb === 'off') {
      const saved = await api('/api/advisor', { method: 'POST', body: { on: verb === 'on' } })
      paintAdvisor(saved)
      note([
        { key: '顾问协作', value: saved.enabled ? '已开启' : '已关闭' },
        { key: '模型', value: saved.modelName || current.modelName || '未配置' },
      ])
      return
    }
    if (verb === 'model') {
      if (!rest) {
        note([
          { key: '当前模型', value: current.modelName || '未配置' },
          { key: '用法', value: '/advisor model <模型登记名称>' },
        ])
        return
      }
      const saved = await api('/api/advisor', {
        method: 'POST',
        body: { on: current.enabled === true, model: rest },
      })
      paintAdvisor(saved)
      note([
        { key: '顾问模型', value: saved.modelName || rest },
        { key: '状态', value: saved.enabled ? '已开启' : '已关闭' },
      ])
      return
    }
    note([
      { key: '用法', value: '/advisor on · /advisor off · /advisor model <模型登记名称>' },
      { key: '单次咨询', value: '网页端提供顾问开关与模型切换；单次只读顾问问题请在终端用 /advisor <问题>' },
    ])
  } catch (error) {
    note([{ key: '操作失败', value: String(error?.message ?? error) }])
  }
}
