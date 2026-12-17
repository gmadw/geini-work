import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
  fetchWeb,
  searchWeb,
} from './web.js'
import { TIME_RANGES } from './web-dates.js'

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
      'Search the web and return titles, URLs and snippets. Results carry a publish-date tag when the date can be parsed ([YYYY-MM-DD], or [日期未知] when a time window is set and the date is unknown). For news or anything time-sensitive pass time_range (day = past 24h, week, month, year) or after/before; results older than the window are filtered out and summarized, and news: true switches to the news vertical (so360 news or searxng news category; other providers fall back to web search). Providers: bing (default, works in mainland China), so360, sogou, baidu, shenma, or searxng (self-hosted). sogou/baidu may answer with a captcha page; try another provider if that happens.',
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
        time_range: {
          type: 'string',
          enum: TIME_RANGES,
          description: 'Only keep results from this recent window: day (past 24h), week (7d), month (30d), year (365d); default any. Mutually exclusive with after/before.',
        },
        after: { type: 'string', description: 'YYYY-MM-DD; only keep results published on or after this date (mutually exclusive with time_range)' },
        before: { type: 'string', description: 'YYYY-MM-DD; only keep results published on or before this date (mutually exclusive with time_range)' },
        news: {
          type: 'boolean',
          description: 'Search the news vertical (so360 news / searxng news category); other providers fall back to web search',
        },
        sort: {
          type: 'string',
          enum: ['relevance', 'date'],
          description: 'relevance keeps engine order (default); date puts newest parsed dates first and undated results last',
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
        timeRange: input.time_range ?? input.timeRange ?? 'any',
        after: input.after,
        before: input.before,
        news: input.news === true,
        sort: input.sort ?? 'relevance',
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