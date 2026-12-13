import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
  fetchWeb,
  searchWeb,
} from './web.js'

function limits(ctx) {
  const config = ctx?.config ?? {}
  return {
    allowPrivate: config.webAllowPrivateNetwork === true,
    timeout: config.webTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: config.webMaxBytes ?? DEFAULT_MAX_BYTES,
  }
}

export const WEB_TOOLS = [
  {
    name: 'WebSearch',
    description:
      'Search the web and return titles, URLs and snippets. Providers: bing (default, works in mainland China), so360, sogou, baidu, shenma, or searxng (self-hosted). sogou/baidu may answer with a captcha page; try another provider if that happens.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of results (default 5)' },
        provider: {
          type: 'string',
          enum: ['bing', 'so360', 'sogou', 'baidu', 'shenma', 'searxng'],
          description: 'Search backend; omit to use searchProvider from config',
        },
      },
      required: ['query'],
    },
    run: async (input, ctx) => {
      const config = ctx?.config ?? {}
      return searchWeb({
        query: input.query,
        provider: input.provider ?? config.searchProvider ?? 'bing',
        baseUrl: config.searchBaseUrl,
        limit: input.limit ?? 5,
        ...limits(ctx),
      })
    },
  },
  {
    name: 'WebFetch',
    description:
      'Fetch an http/https URL and return readable text, title and top links. Scripts, styles and markup are stripped; private network addresses are blocked unless webAllowPrivateNetwork is enabled.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http/https URL to fetch' },
        maxChars: { type: 'integer', minimum: 500, maximum: 50_000, description: 'Max text characters to return' },
      },
      required: ['url'],
    },
    run: async (input, ctx) =>
      fetchWeb({
        url: input.url,
        maxChars: input.maxChars ?? DEFAULT_MAX_CHARS,
        ...limits(ctx),
      }),
  },
]
