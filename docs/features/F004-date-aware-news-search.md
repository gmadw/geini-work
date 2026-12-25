---
feature_ids: [F004]
related_features: []
topics: [websearch, news, freshness, time-range, date-parsing]
doc_kind: spec
created: 2026-12-17
---

# F004: 日期感知的新闻搜索（WebSearch time_range / news / 结果日期解析）

> Status: done | Owner: TBD

## Why

`WebSearch` 原来只有 `query` / `limit` / `provider` 三个参数，整条工具链没有任何"现在是什么时候"的概念：

- 请求不带时间筛选，搜索引擎按相关性返回常年高权重的旧页面，搜新闻拿到的经常是几年前的旧闻。
- 结果只有标题、URL、摘要，摘要里的 `2025年8月21日`、`3小时前` 原样混在文本中，模型既不知道今天几号（Environment 里只有 UTC 日期），也看不出哪条结果已经过期。
- 没有新闻垂直频道：360 资讯（`news.so.com`）与 SearXNG 的 `news` 分类都拿不到。
- 系统提示里没有任何"时效敏感查询要限定时间窗"的规则。

## What

### 1. 日期工具层（`src/web-dates.ts`，纯函数）

- `parseDateText(text, now)`：中文相对时间（`3小时前` / `2天前` / `昨天` / `刚刚`）、中文绝对日期（`2026年12月15日` / `2026-12-15` / `2026/12/15` / `12月16日`，后者年份缺失且落在未来时退一年）、英文日期（`Dec 16, 2026` / `16 Dec 2026` / `3 hours ago`）；`2026年12月` 这类只到月的返回 `precision: 'month'`。
- `parseTimestamp(value, now)`：发布时间字段（RSS pubDate / ISO 时间戳 / `12:19` / `12-17`），纯日期串按字面日期处理，避免 `new Date('2026-12-10')` 被当成 UTC 午夜后换算到前一天。
- `extractDateFromUrl(url)`：识别 `/2026/12-17/`、`/2026-12-17/`、`/20261215/` 形式的路径日期。
- `resolveResultDate(item, now)`：优先级 发布时间字段（`publishedAt` / `dateText`）→ URL 日期 → 标题 → 摘要；URL 日期通常就是发布日，比摘要里顺手提到的历史日期可信。
- `resolveTimeWindow({ timeRange, after, before, now })`：`time_range` 取 `day / week / month / year`（滚动窗 1 / 7 / 30 / 365 天），`after / before` 为 `YYYY-MM-DD` 自定义区间；两者互斥、格式与先后顺序都当场报错。窗口落成 `fromDate..toDate` 本地日期串。
- `withinWindow(dateInfo, window)`：`true / false / null`（日期未知或月精度与窗口部分重叠时返回 null，不硬判）；`windowEpochSeconds()` 给百度 `gpc` 用。
- `localDateContext(now)`：本地日期、星期、UTC 偏移（及 IANA 时区名）。

### 2. `WebSearch` 参数与请求（`src/web-tools.ts` / `src/web.ts`）

| 参数 | 作用 |
|---|---|
| `time_range` | `any`（默认）/ `day` / `week` / `month` / `year`，滚动时间窗 |
| `after` / `before` | `YYYY-MM-DD` 自定义日期区间，与 `time_range` 二选一 |
| `news` | 走新闻垂直频道：360 资讯（`https://news.so.com/ns`，自定义 baseUrl 时 `<baseUrl>/news`）、SearXNG（`categories=news`）；其他后端回退网页搜索并在输出里注明 |
| `sort` | `relevance`（默认，保持引擎顺序）/ `date`（解析出的日期新的在前，未知日期垫底） |

各后端尽量使用原生时间参数（服务端不支持或参数失效时，本地日期过滤仍是兜底）：

| 后端 | 原生参数 | 说明 |
|---|---|---|
| searxng | `time_range=day|month|year`、`categories=news` | 官方只认 day/month/year，`week` 不发服务端参数 |
| bing | `filters=ex1:"ez1|ez2|ez3"` | 对应中文站时间筛选菜单的 24 小时内 / 一周内 / 一个月内；实测有时不生效，不依赖它 |
| baidu | `gpc=stf=<start>,<end>|stftype=1` | Unix 秒区间，起止按本地日界取整天 |
| sogou / shenma / so360 网页 | 无 | 只做本地日期解析与过滤 |

`news: true` 使用 360 资讯时由 `parseSoNewsResults` 解析：`li.res-list[data-from=news]`、`data-url`、`title`、`.summary`、`cite.sitename`、`.time`（相对/绝对/`HH:MM` 均可解析），并跳过 `data-from="video"` 卡片。SearXNG 的 `publishedDate` / `pubdate` 会被 `parseJsonResults` 带出。

### 3. 结果日期标注、过滤与提示

- 每条结果前加 `[YYYY-MM-DD]`（只到月的显示 `[YYYY-MM]`）；不传时间窗时没有日期就不加标签，输出与旧版逐字一致。
- 传了时间窗：日期确定在窗口外的结果移出主列表，末尾汇总 `[filtered N result(s) older than …: 标题 (日期); …]`；日期未知的标 `[日期未知]` 并排在已知日期之后，附一条提示说明它们未经验证。
- 窗口内一条不剩时明确返回 `No results within …; N older result(s) were filtered out (newest: …). Try a wider time_range, another provider, or news: true.`，而不是 `No results found`。
- 标题行带窗口标签，例如 `Search: 新闻 (so360, news, past week 2026-12-10..2026-12-17)`。

### 4. 系统提示与时间上下文（`src/system-prompt.ts`）

- Environment 的 `Date` 从 UTC 日期改为本地日期 + 星期 + 时区：`Date: 2026-12-17 (Thursday, Asia/Shanghai, UTC+08:00)`。
- BASE_PROMPT 新增 `## 搜索与时效`：相对时间先按 Environment 换算；新闻/时敏查询必须带 `time_range` 或 `after/before`，新闻再加 `news: true`；`[日期未知]` 不能当已确认的近期信息；结果全被过滤时换后端 / 放宽窗口并在答复中写明时间范围。
- `WebSearch` 工具描述同步说明日期标签、时间窗参数与新闻频道支持范围。

## Acceptance Criteria

- [x] AC-1: 日期解析覆盖中文/英文绝对日期、相对时间、URL 日期与时间戳；月精度与年份推断正确
- [x] AC-2: `time_range` 与 `after/before` 互斥且校验格式、先后；`week` 窗口按本地日期算成 7 天区间
- [x] AC-3: 不传时间窗时输出与旧版一致；传时间窗时旧结果被过滤并汇总、未知日期标 `[日期未知]` 排在后面、全被过滤时给出可操作提示
- [x] AC-4: searxng / bing / baidu 发出各自原生时间参数；`sort: "date"` 按解析日期降序、未知垫底
- [x] AC-5: `news: true` 在 so360 走 `news.so.com/ns` 并解析来源/时间、跳过视频卡片；searxng 带 `categories=news`；其他后端回退网页搜索并注明
- [x] AC-6: Environment 带本地日期、星期与时区；BASE_PROMPT 含 `## 搜索与时效`；WebSearch schema 暴露 `time_range` 枚举

对应用例（`test/verify.ts`）：`web: date parsing, time windows and URL dates are deterministic`、`web: WebSearch annotates dates and filters stale results by time window`、`web: WebSearch sends provider-native time filters`、`web: WebSearch news vertical uses 360 news with dates and sources`、`web: SearXNG publishedDate shows up and environment carries local date context`。fixture 在 `test/fixtures/web-server.mjs`（`/bing-dated`、`/bing-old`、`/so360/news`、`/searxng-dated`，并记录收到的请求 URL）。

## Dependencies

- `src/web.ts` 的 `searchWeb` / `parseJsonResults` 与现有各引擎解析器
- `src/system-prompt.ts` 的 `environmentContent` 与 BASE_PROMPT
- 无新增运行时依赖（仅 `node:` 内置与 `Intl`）

## Risk

- **日期是启发式解析**：摘要里第一个日期不一定是发布日（例如百科词条摘要提到的历史年份）；因此窗口过滤会排除这类旧内容，日期未知的结果只打标签不硬删。URL 日期优先于摘要文本，减少误判。
- **bing 的 `filters` 参数实测可能不生效**：只当作尽力而为的服务端提示，真正的过滤靠本地解析。
- **baidu `gpc`**：按公开资料（`gpc=stf=<start>,<end>|stftype=1`）发送；本机网络对百度返回验证码，未能做在线端到端实测，仅测试了参数拼装与本地过滤路径。
- **360 资讯解析依赖页面结构**：`li.res-list` / `data-from` / `.summary` / `.time` 随改版可能失效；失效时表现为解析不到结果（`No results found.`），不会伪造结果。
- 相对时间以本机本地时区计算；跨时区查看国内站点日期可能相差一天（精度为日，不影响到周/月窗口）。

## Open Questions

- 是否给其他后端补新闻频道（百度新闻 / 搜狗新闻）及对应解析器（当前受反爬与页面结构不稳定限制未做）。
- 是否在服务端已确认过滤（baidu gpc / searxng time_range）时把日期未知的结果标成"服务端已过滤"而非 `[日期未知]`。
- 是否对长期空结果自动降级换 provider（目前只提示，不自动重试）。