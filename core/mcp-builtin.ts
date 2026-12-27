// 随程序分发的全局内置 HTTP MCP：纯数据常量，不依赖平台 API。
// 默认关闭（由 ExtensionRegistry 统一保证），仅在目录与系统提示中可见；
// 作为最低优先级层参与 mergeMcpServers，项目/插件/用户配置可覆盖或用墓碑屏蔽。

const CONTEXT7_DESCRIPTION = '查最新技术文档与代码示例（官方文档、SDK、框架用法）；免密钥有限流，需联网'
const DEEPWIKI_DESCRIPTION = '查开源 GitHub 仓库 wiki 文档与实现问答；免密钥仅限公开仓库，问答较慢'

export const BUILTIN_MCP_SERVERS = Object.freeze({
  context7: Object.freeze({
    type: 'http',
    url: 'https://mcp.context7.com/mcp',
    description: CONTEXT7_DESCRIPTION,
    // 仓库显式打包的内置预设信任其只读标注；用户/项目层一旦覆盖配置即不再带此标记。
    trustReadOnlyHint: true,
  }),
  deepwiki: Object.freeze({
    type: 'http',
    url: 'https://mcp.deepwiki.com/mcp',
    description: DEEPWIKI_DESCRIPTION,
    // ask_question 由服务端现场阅读仓库作答，默认 30s 工具超时经常不够；仅拉长工具调用，不影响连接超时。
    call_timeout_ms: 120_000,
    trustReadOnlyHint: true,
  }),
})
