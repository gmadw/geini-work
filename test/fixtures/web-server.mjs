import http from 'node:http'

const PAGE = `<!doctype html><html><head><title>Geini 测试页</title>
<style>.x { color: red }</style><script>window.SECRET = 'do-not-show'</script></head>
<body><h1>你好，网络工具</h1><p>第一段正文。</p><p>第二段 &amp; 实体。</p>
<a href="https://example.com/a">示例链接</a><a href="/relative">相对链接</a></body></html>`

const BING = `<html><body><ul>
<li class="b_algo"><h2><a href="https://example.com/one">第一个结果</a></h2><div class="b_caption"><p>摘要一 &amp; 更多</p></div></li>
<li class="b_algo"><h2><a href="https://example.org/two">第二个结果</a></h2><p>摘要二</p></li>
<li class="b_algo"><h2><a href="https://example.com/one">重复结果</a></h2><p>应被去重</p></li>
</ul></body></html>`

const SO360 = `<html><body>
<li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=abc" data-mdurl="https://360.example/1">360 结果一</a></h3><span class="res-list-summary" data-result-summary>来自 360 的摘要 &amp; 更多</span></li>
<li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=def" data-mdurl="https://360.example/2">360 结果二</a></h3><span class="res-list-summary" data-result-summary>第二个摘要</span></li>
</body></html>`

const SEARXNG = {
  results: [{ title: 'SearXNG 结果', url: 'https://searx.example/1', content: '自建实例摘要' }],
}

const SOGOU = `<html><body>
<div class="vrwrap"><h3 class="vr-title"><a href="/link?url=abc" url="https://sogou.example/1">搜狗结果一</a></h3>
<div class="text-layout"><p>来自搜狗的摘要 &amp; 更多</p></div></div>
<div class="vrwrap"><h3 class="pt"><a href="https://sogou.example/2">搜狗结果二</a></h3>
<span class="space-txt">第二个搜狗摘要</span></div>
</body></html>`

const BAIDU = `<html><body>
<div class="result c-container new-pmd" id="1" mu="https://baidu.example/1"><h3 class="t"><a href="https://www.baidu.com/link?url=abc">百度结果一</a></h3><div class="c-abstract">百度摘要 &amp; 内容</div></div>
<div class="result-op c-container" id="2" mu="http://nourl.ubs.baidu.com/2"><h3><a href="https://baidu.example/2">百度结果二</a></h3><span class="content-right_x">第二段百度摘要</span></div>
<div class="result c-container" id="3" mu="https://image.baidu.com/search/index?word=x"><h3><a href="https://image.baidu.com/x">百度图片卡片</a></h3></div>
</body></html>`

const SHENMA = `<html><body>
<div class="sc sc_natural_result result js-nature-result" data-sc="{&quot;sc&quot;:&quot;nature_result&quot;,&quot;u&quot;:&quot;https://shenma.example/1&quot;}"><a href="https://m.sm.cn/redirect?u=1"><div class="qk-title-text qk-font-bold"><em>神马</em>结果一</div><div class="qk-paragraph-text">神马摘要 &amp; 更多</div></a></div>
<div class="sc sc_natural_result result" data-recotitle="神马结果二"><a href="https://shenma.example/2"><div class="qk-title-text">神马结果二</div></a></div>
</body></html>`

function localYmd(date) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function daysFromToday(offset) {
  const now = new Date()
  return localYmd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))
}

const DATED_BING = `<html><body><ul>
<li class="b_algo"><h2><a href="https://example.com/old">过期结果</a></h2><p>${daysFromToday(-400)} 这是很久以前的消息</p></li>
<li class="b_algo"><h2><a href="https://example.com/fresh">新鲜结果</a></h2><p>${daysFromToday(0)} 这是最近的消息</p></li>
<li class="b_algo"><h2><a href="https://example.com/unknown">无日期结果</a></h2><p>这条摘要没有任何日期</p></li>
</ul></body></html>`

const OLD_BING = `<html><body><ul>
<li class="b_algo"><h2><a href="https://example.com/old">过期结果</a></h2><p>${daysFromToday(-400)} 这是很久以前的消息</p></li>
</ul></body></html>`

const SO_NEWS = `<html><body>
<li class="res-list full-txtnews" data-from="news" data-url="https://news.example/old"><a hidefocus="true" href="https://news.example/old" title="陈旧新闻"><h3 class="g-title"><div class="g-txt-inner">陈旧新闻</div></h3><div class="g-figure-caption r-content"><p class="g-ellipsis3 summary">陈旧摘要</p><p class="g-linkinfo info r-c-info"><cite class="sitename">示例旧闻</cite><span class="g-linkinfo-txt g-c-gray time">${daysFromToday(-400)}</span></p></div></a></li>
<li class="res-list full-txtnews" data-from="news" data-url="https://news.example/fresh"><a hidefocus="true" href="https://news.example/fresh" title="新鲜新闻"><h3 class="g-title"><div class="g-txt-inner">新鲜<em>新闻</em></div></h3><div class="g-figure-caption r-content"><p class="g-ellipsis3 summary">新鲜摘要</p><p class="g-linkinfo info r-c-info"><cite class="sitename">示例日报</cite><span class="g-linkinfo-txt g-c-gray time">${daysFromToday(0)}</span></p></div></a></li>
<li class="res-list full-txtnews" data-from="news" data-url="https://news.example/undated"><a hidefocus="true" href="https://news.example/undated" title="无日期新闻"><h3 class="g-title"><div class="g-txt-inner">无日期新闻</div></h3><p class="g-ellipsis3 summary">没有时间的新闻</p></a></li>
<li class="res-list full-txtvideo" data-from="video" data-url="https://video.example/1"><a hidefocus="true" href="https://video.example/1" title="视频卡片"><h3 class="g-title"><div class="g-txt-inner">视频卡片</div></h3></a></li>
</body></html>`

const SEARXNG_DATED = {
  results: [{
    title: 'SearXNG 带日期结果',
    url: 'https://searx.example/dated',
    content: '带发布时间的摘要',
    publishedDate: '2026-12-15T12:00:00Z',
  }],
}

export function startWebServer() {
  return new Promise(resolve => {
    const requests = []
    const server = http.createServer((req, res) => {
      requests.push(req.url)
      const path = new URL(req.url, 'http://127.0.0.1').pathname
      const send = (status, body, type = 'text/html; charset=utf-8', headers = {}) => {
        res.writeHead(status, { 'content-type': type, ...headers })
        res.end(body)
      }
      if (path === '/page') return send(200, PAGE)
      if (path === '/bing') return send(200, BING)
      if (path === '/bing-dated') return send(200, DATED_BING)
      if (path === '/bing-old') return send(200, OLD_BING)
      if (path === '/so360') return send(200, SO360)
      if (path === '/so360/news') return send(200, SO_NEWS)
      if (path === '/sogou') return send(200, SOGOU)
      if (path === '/baidu') return send(200, BAIDU)
      if (path === '/shenma') return send(200, SHENMA)
      if (path === '/captcha') return send(200, '<html><body><div id="captcha">请输入验证码</div></body></html>')
      if (path === '/searxng' || path === '/searxng/search') {
        return send(200, JSON.stringify(SEARXNG), 'application/json')
      }
      if (path === '/searxng-dated' || path === '/searxng-dated/search') {
        return send(200, JSON.stringify(SEARXNG_DATED), 'application/json')
      }
      if (path === '/v1/models') {
        return send(
          200,
          JSON.stringify({ data: [{ id: 'mock-model' }, { id: 'mock-model-2', context_length: 32768 }] }),
          'application/json',
        )
      }
      if (path === '/redirect') return send(302, '', 'text/plain', { location: '/page' })
      if (path === '/big') return send(200, 'x'.repeat(5000))
      if (path === '/no-json' || path === '/no-json/search') return send(200, 'not json', 'text/plain')
      return send(404, 'not found', 'text/plain')
    })
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        close: () => new Promise(done => server.close(done)),
      })
    })
  })
}
