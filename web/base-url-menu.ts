// 接口地址右侧的厂商预设：点箭头展开，只列当前 API 类型能直连的 BASE URL。
// 列表放在 fixed 浮层里，因为表单自己在 .pane-body 里滚动，绝对定位会被裁掉。
import { icon } from './view.ts'

export const BASE_URL_GROUPS = [
  {
    label: '国内云',
    vendors: [
      {
        name: 'DeepSeek',
        endpoints: {
          openai: 'https://api.deepseek.com',
          responses: 'https://api.deepseek.com',
          // DeepSeek 官方 Anthropic 兼容端点在 /anthropic 下；根地址是 OpenAI 风格端点。
          anthropic: 'https://api.deepseek.com/anthropic',
        },
      },
      {
        name: 'MiniMax',
        endpoints: {
          openai: 'https://api.minimax.cn/v1',
          responses: 'https://api.minimax.cn/v1',
          anthropic: 'https://api.minimax.cn/anthropic',
        },
      },
      {
        name: '词元优选 TokenPlus',
        endpoints: {
          openai: 'https://api.tokenplus.cn/v1',
          responses: 'https://api.tokenplus.cn/v1',
          anthropic: 'https://api.tokenplus.cn/v1',
        },
      },
      {
        name: '腾讯 TokenHub',
        endpoints: {
          openai: 'https://tokenhub.tencentmaas.com/v1',
          responses: 'https://tokenhub.tencentmaas.com/v1',
          anthropic: 'https://tokenhub.tencentmaas.com/v1',
        },
      },
      {
        name: '腾讯混元',
        note: '腾讯云已宣布这款接口即将下线',
        endpoints: {
          openai: 'https://api.hunyuan.cloud.tencent.com/v1',
          responses: 'https://api.hunyuan.cloud.tencent.com/v1',
          anthropic: 'https://api.hunyuan.cloud.tencent.com/anthropic',
        },
      },
      {
        name: '千问 AI 平台',
        endpoints: {
          openai: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
          responses: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
          anthropic: 'https://maas.qianwenaiapi.com/apps/anthropic',
          dashscope: 'https://maas.qianwenaiapi.com/api/v1',
        },
      },
      {
        name: '阿里云百炼',
        note: '把 {WorkspaceId} 换成业务空间 ID',
        endpoints: {
          openai: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
          responses: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
          anthropic: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/apps/anthropic',
          dashscope: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1',
        },
      },
      {
        name: '火山方舟',
        endpoints: {
          openai: 'https://ark.cn-beijing.volces.com/api/v3',
          responses: 'https://ark.cn-beijing.volces.com/api/v3',
          anthropic: 'https://ark.cn-beijing.volces.com/api/compatible/v1',
        },
      },
      {
        name: '百度千帆',
        endpoints: {
          // 千帆 OpenAI 兼容接口在 /v2 下，Anthropic 兼容接口在 /anthropic 下。
          openai: 'https://qianfan.baidubce.com/v2',
          responses: 'https://qianfan.baidubce.com/v2',
          anthropic: 'https://qianfan.baidubce.com/anthropic',
        },
      },
      {
        name: 'Kimi',
        endpoints: {
          openai: 'https://api.moonshot.cn/v1',
          responses: 'https://api.moonshot.cn/v1',
          anthropic: 'https://api.moonshot.cn/anthropic',
        },
      },
      {
        name: '硅基流动 SiliconFlow',
        endpoints: {
          openai: 'https://api.siliconflow.cn/v1',
          anthropic: 'https://api.siliconflow.cn/v1',
        },
      },
      {
        name: '智谱 BigModel',
        endpoints: {
          openai: 'https://open.bigmodel.cn/api/paas/v4',
          responses: 'https://open.bigmodel.cn/api/v1',
        },
      },
      {
        name: 'Z.AI',
        endpoints: {
          openai: 'https://api.z.ai/api/paas/v4',
          responses: 'https://api.z.ai/api/v1',
          anthropic: 'https://api.z.ai/api/anthropic',
          'zai-agent': 'https://api.z.ai/api/v1/agents',
        },
      },
    ],
  },
  {
    label: '海外云',
    vendors: [
      {
        name: 'Google Gemini（OpenAI 兼容）', note: '使用 /v1beta/openai 兼容层，提供 Chat Completions、流式与函数调用',
        endpoints: { openai: 'https://generativelanguage.googleapis.com/v1beta/openai' },
      },
      {
        name: 'OpenRouter',
        endpoints: {
          openai: 'https://openrouter.ai/api/v1',
          responses: 'https://openrouter.ai/api/v1',
          anthropic: 'https://openrouter.ai/api/v1',
        },
      },
      {
        name: 'OpenCode Go',
        endpoints: {
          openai: 'https://opencode.ai/inference/go/openai/v1',
          responses: 'https://opencode.ai/inference/go/openai/v1',
          anthropic: 'https://opencode.ai/inference/go/anthropic/v1',
        },
      },
      {
        name: 'OpenCode Zen',
        endpoints: {
          openai: 'https://opencode.ai/inference/openai/v1',
          responses: 'https://opencode.ai/inference/openai/v1',
          anthropic: 'https://opencode.ai/inference/anthropic/v1',
        },
      },
      {
        name: 'Together AI',
        endpoints: {
          openai: 'https://api.together.xyz/v1',
          responses: 'https://api.together.xyz/v1',
          anthropic: 'https://api.together.xyz/v1',
        },
      },
    ],
  },
  {
    label: '本地部署',
    vendors: [
      // 这几家推理服务都把三种协议挂在同一个 /v1 下（Anthropic 是 /v1/messages，Responses 是 /v1/responses），
      // 所以一条地址在三种类型里都能用；note 只标注起步版本，老版本会 404。
      {
        name: 'Ollama',
        note: 'Responses 需 v0.13.3 及以上',
        endpoints: {
          openai: 'http://127.0.0.1:11434/v1',
          responses: 'http://127.0.0.1:11434/v1',
          anthropic: 'http://127.0.0.1:11434/v1',
        },
      },
      {
        name: 'LM Studio',
        note: 'Anthropic 需 0.4.1 及以上',
        endpoints: {
          openai: 'http://127.0.0.1:1234/v1',
          responses: 'http://127.0.0.1:1234/v1',
          anthropic: 'http://127.0.0.1:1234/v1',
        },
      },
      {
        name: 'vLLM',
        endpoints: {
          openai: 'http://127.0.0.1:8000/v1',
          responses: 'http://127.0.0.1:8000/v1',
          anthropic: 'http://127.0.0.1:8000/v1',
        },
      },
      {
        name: 'llama.cpp',
        note: 'Anthropic 需 2026-06 之后的版本',
        endpoints: {
          openai: 'http://127.0.0.1:8080/v1',
          responses: 'http://127.0.0.1:8080/v1',
          anthropic: 'http://127.0.0.1:8080/v1',
        },
      },
      {
        name: 'SGLang',
        note: 'Anthropic 需 v0.5.9 及以上',
        endpoints: {
          openai: 'http://127.0.0.1:30000/v1',
          responses: 'http://127.0.0.1:30000/v1',
          anthropic: 'http://127.0.0.1:30000/v1',
        },
      },
      {
        name: 'Xinference',
        note: 'Responses 需 4.0 及以上',
        endpoints: {
          openai: 'http://127.0.0.1:9997/v1',
          responses: 'http://127.0.0.1:9997/v1',
          anthropic: 'http://127.0.0.1:9997/v1',
        },
      },
      {
        name: 'Strata',
        note: '端口以 strata launch --status 显示为准',
        endpoints: {
          openai: 'http://127.0.0.1:47831/v1',
          responses: 'http://127.0.0.1:47831/v1',
          anthropic: 'http://127.0.0.1:47831/v1',
        },
      },
      {
        name: 'FreeToken',
        endpoints: {
          openai: 'http://127.0.0.1:1919/v1',
          responses: 'http://127.0.0.1:1919/v1',
          anthropic: 'http://127.0.0.1:1919/v1',
        },
      },
      {
        name: 'Superfluid',
        endpoints: {
          openai: 'http://127.0.0.1:8453/v1',
          responses: 'http://127.0.0.1:8453/v1',
          anthropic: 'http://127.0.0.1:8453/v1',
        },
      },
      {
        name: 'New API',
        endpoints: {
          openai: 'http://127.0.0.1:3000/v1',
          responses: 'http://127.0.0.1:3000/v1',
          anthropic: 'http://127.0.0.1:3000/v1',
        },
      },
      { name: 'One API', note: '只提供 Chat Completions', endpoints: { openai: 'http://127.0.0.1:3000/v1' } },
      { name: 'Atomic Chat', note: '只提供 Chat Completions', endpoints: { openai: 'http://127.0.0.1:1337/v1' } },
    ],
  },
]

// 同一份地址表也兜底「每种 API 类型的默认地址」：服务端读不到配置时表单仍然可用。
export const DEFAULT_BASE_URLS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.siliconflow.cn/v1',
  responses: 'https://api.openai.com/v1',
  dashscope: 'https://maas.qianwenaiapi.com/api/v1',
  'zai-agent': 'https://api.z.ai/api/v1/agents',
}

const PROTOCOL_NAMES = {
  anthropic: 'Anthropic',
  openai: 'OpenAI 兼容',
  responses: 'Responses',
  dashscope: 'DashScope 原生',
  'zai-agent': 'Agent Chat',
}

// 按协议取清单：分组还在，没有该协议的厂商整条消失。
export function presetsFor(protocol) {
  const groups = []
  for (const group of BASE_URL_GROUPS) {
    const items = []
    for (const vendor of group.vendors) {
      const url = vendor.endpoints[protocol]
      if (url) items.push({ name: vendor.name, url, note: vendor.note })
    }
    if (items.length) groups.push({ label: group.label, items })
  }
  return groups
}

const norm = url => String(url ?? '').trim().replace(/\/+$/, '')

// 换 API 类型时给现有地址找一条对得上的：先同一家厂商的该协议端点，再退回该类型的默认地址。
// 返回 undefined 表示这不是预设里的地址（可能是自建网关），调用方原样保留。
export function rewireUrl(url, protocol) {
  const wanted = norm(url)
  if (!wanted) return undefined
  for (const group of BASE_URL_GROUPS) {
    for (const vendor of group.vendors) {
      const known = Object.values(vendor.endpoints).some(endpoint => norm(endpoint) === wanted)
      if (!known) continue
      // 这家没有该协议的端点：宁可换成该协议的默认地址，也不把 A 家的端点留在 B 协议下。
      return vendor.endpoints[protocol] ?? DEFAULT_BASE_URLS[protocol] ?? ''
    }
  }
  return undefined
}

export function createBaseUrlMenu({ button, anchor = null, menu, protocol, current = () => '', onPick }) {
  const isOpen = () => !menu.classList.contains('hidden')
  // 清单与整个「输入框 + 箭头」对齐，不跟着箭头跑：贴在字段下方才看得出它属于哪个字段。
  const target = anchor ?? button
  const protocolOf = typeof protocol === 'function' ? protocol : () => protocol

  function buildItem(preset, value) {
    const selected = norm(preset.url) === norm(value)
    const item = document.createElement('button')
    item.type = 'button'
    item.className = `url-item${selected ? ' is-current' : ''}`
    item.dataset.name = preset.name
    item.dataset.url = preset.url
    item.setAttribute('role', 'option')
    item.setAttribute('aria-selected', String(selected))
    item.tabIndex = -1
    item.title = preset.note ? `${preset.url}\n${preset.note}` : preset.url

    const line = document.createElement('span')
    line.className = 'url-item-line'
    const name = document.createElement('span')
    name.className = 'url-item-name'
    name.textContent = preset.name
    line.append(name)
    if (selected) line.append(icon('check', 'ico url-item-check'))

    const url = document.createElement('span')
    url.className = 'url-item-url'
    url.textContent = preset.url

    item.append(line, url)
    return item
  }

  function render() {
    const type = protocolOf()
    const value = current()
    menu.replaceChildren()
    const groups = presetsFor(type)
    if (!groups.length) {
      const empty = document.createElement('p')
      empty.className = 'url-empty'
      empty.textContent = `${PROTOCOL_NAMES[type] ?? type} 还没有登记预设地址，直接手填即可。`
      menu.append(empty)
      return
    }
    for (const group of groups) {
      const head = document.createElement('p')
      head.className = 'url-group'
      head.textContent = group.label
      menu.append(head)
      for (const preset of group.items) menu.append(buildItem(preset, value))
    }
  }

  // 浮层贴着字段下方展开；下面放不下就翻到上方。位置只算一次，滚动即收起，避免跟丢。
  function place() {
    const rect = target.getBoundingClientRect()
    const margin = 12
    const gap = 6
    const width = Math.min(rect.width, window.innerWidth - margin * 2)
    menu.style.width = `${width}px`
    menu.style.left = `${Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin)}px`
    const below = window.innerHeight - rect.bottom - gap - margin
    const above = rect.top - gap - margin
    const down = below >= 220 || below >= above
    menu.style.maxHeight = `${Math.max(180, Math.min(400, down ? below : above))}px`
    const top = down ? rect.bottom + gap : Math.max(margin, rect.top - gap - menu.offsetHeight)
    menu.style.top = `${top}px`
  }

  function close({ focus = false }: any = {}) {
    if (!isOpen()) return
    menu.classList.add('hidden')
    button.setAttribute('aria-expanded', 'false')
    if (focus) button.focus()
  }

  function open() {
    if (isOpen()) return
    render()
    menu.classList.remove('hidden')
    button.setAttribute('aria-expanded', 'true')
    place()
    const selected = menu.querySelector('.url-item.is-current') ?? menu.querySelector('.url-item')
    selected?.focus()
  }

  function move(delta) {
    const items = [...menu.querySelectorAll('.url-item')]
    if (!items.length) return
    const index = items.indexOf(document.activeElement)
    const next = index < 0 ? 0 : (index + delta + items.length) % items.length
    items[next].focus()
  }

  button.addEventListener('click', () => (isOpen() ? close({ focus: true }) : open()))
  button.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      open()
      return
    }
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault()
      event.stopPropagation()
      close({ focus: true })
    }
  })
  menu.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close({ focus: true })
      return
    }
    if (event.key === 'Tab') close()
  })
  menu.addEventListener('click', event => {
    const item = event.target.closest('.url-item')
    if (!item) return
    close()
    onPick({ name: item.dataset.name, url: item.dataset.url })
  })
  // 点别处、滚动表单、改窗口尺寸，浮层都该收起：它是一次性选择，不跟着走。
  document.addEventListener('mousedown', event => {
    if (!isOpen()) return
    if (menu.contains(event.target) || button.contains(event.target)) return
    close()
  })
  window.addEventListener('resize', () => close())
  window.addEventListener('scroll', event => {
    if (isOpen() && !menu.contains(event.target)) close()
  }, true)

  return { open, close, isOpen }
}
