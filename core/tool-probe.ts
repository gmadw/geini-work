import { apiUrl } from './api-url.ts'
// 可选工具调用能力实测（checkTools=true 时才跑）：验证端点是否返回原生 tool_calls / tool_use。
function authHeaders(config) {
  const key = String(config.apiKey ?? '').trim()
  if (config.provider === 'anthropic') return { ...(key ? { 'x-api-key': key } : {}), 'anthropic-version': '2023-06-01' }
  return key ? { authorization: `Bearer ${key}` } : {}
}
// 可选工具调用能力实测：发送一个最小 ping 工具请求，看端点是返回原生 tool_calls / tool_use，还是 4xx 拒绝或纯文本。
// 默认关闭（checkTools=false），不给探测增加额外推理请求；工具探针失败区分“协议拒绝”（false）与“网络/5xx 未知”（null）。
export async function probeToolCalling(config, { fetchImpl = fetch, timeoutMs = 10000 }: any = {}) {
  if (config.provider !== 'openai' && config.provider !== 'anthropic') {
    return { supported: config.provider === 'dashscope' ? null : false, reason: `provider="${config.provider}" 不走 OpenAI/Anthropic 工具调用探测（zai-agent 协议本身不发送 tools）` }
  }
  const isAnthropic = config.provider === 'anthropic'
  const url = apiUrl(config.baseUrl, isAnthropic ? '/v1/messages' : '/v1/chat/completions')
  const body = isAnthropic
    ? { model: config.model, max_tokens: 64, messages: [{ role: 'user', content: 'Call the geini_probe_ping tool now.' }], tools: [{ name: 'geini_probe_ping', description: 'Healthcheck ping tool', input_schema: { type: 'object', properties: {} } }] }
    : { model: config.model, stream: false, max_tokens: 64, tool_choice: 'auto', tools: [{ type: 'function', function: { name: 'geini_probe_ping', description: 'Healthcheck ping tool', parameters: { type: 'object', properties: {} } } }], messages: [{ role: 'user', content: 'Call the geini_probe_ping tool now.' }] }
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', ...authHeaders(config) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    if (!response.ok) {
      const detail = text.trim().slice(0, 200)
      if ([400, 404, 422].includes(response.status)) return { supported: false, reason: `HTTP ${response.status}（端点拒绝工具参数）${detail ? ': ' + detail : ''}` }
      return { supported: null, reason: `HTTP ${response.status}（服务端错误，无法判断工具支持）${detail ? ': ' + detail : ''}` }
    }
    let json
    try { json = JSON.parse(text) } catch { return { supported: null, reason: '探测响应不是合法 JSON（可能是流式响应或网关改写）' } }
    const ok = isAnthropic
      ? Array.isArray(json?.content) && json.content.some(block => block?.type === 'tool_use')
      : Array.isArray(json?.choices?.[0]?.message?.tool_calls) && json.choices[0].message.tool_calls.length > 0
    return { supported: Boolean(ok), reason: ok ? '响应包含原生 tool_use/tool_calls' : 'HTTP 200 但响应未产生工具调用（可能是纯文本输出或模型忽略工具）' }
  } catch (error) {
    return { supported: null, reason: `工具探测请求失败：${error?.message ?? String(error)}` }
  }
}

