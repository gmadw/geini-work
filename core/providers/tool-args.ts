// 工具调用参数解析（纯函数，五类协议共用）：坏 JSON、数组、标量、null 都不能静默变成 {} 去触发工具默认行为。
// 解析失败统一返回 input_error，由 Agent 以「参数不合法」的 tool_result 回喂模型（与 OpenAI 协议路径原有行为一致）。
export function parseToolArguments(text) {
  if (!text || !String(text).trim()) return { input: {} }
  try {
    const input = JSON.parse(String(text))
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { input: {}, input_error: 'Invalid tool arguments JSON: expected an object' }
    }
    return { input }
  } catch (error) {
    return { input: {}, input_error: `Invalid tool arguments JSON: ${error?.message ?? 'parse error'}` }
  }
}