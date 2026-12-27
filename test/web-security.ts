import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  checkRequestBoundary,
  constantTimeEqual,
  createAuthThrottle,
  hostAllowed,
  originAllowed,
} from '../core/web-security.ts'
import { startWebServer as startGeiniWebServer } from '../src/web-server.ts'

let passed = 0
let failed = 0

async function check(name, run) {
  try {
    await run()
    passed += 1
    console.log(`ok ${passed + failed} - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok ${passed + failed} - ${name}`)
    console.error(error?.stack ?? error)
  }
}

function rawRequest({ port, path: requestPath, method = 'GET', headers = {}, body = '' }: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method, headers }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function testConfig() {
  return {
    provider: 'anthropic',
    baseUrl: 'http://127.0.0.1:1',
    model: 'mock-model',
    apiKey: '',
    mock: true,
    permissionMode: 'default',
    maxContextTokens: 10_000,
    maxTokens: 1000,
    thinkingMode: 'auto',
    reasoningEffort: 'medium',
    thinkingBudgetTokens: 100,
  }
}

const runtime = () => ({ hooks: {}, skills: new Map(), memory: [], plugins: [], commands: {}, extraTools: [], mcp: { clients: [] } })

await check('web boundary: Host 白名单挡 DNS rebinding，Origin 必须同源', () => {
  for (const host of ['127.0.0.1:8687', 'localhost:8687', '[::1]:8687', '127.0.0.1', 'LOCALHOST:1']) {
    assert.equal(hostAllowed(host, { boundHost: '127.0.0.1' }), true, host)
  }
  for (const host of ['evil.example:8687', '127.0.0.1.evil.example', 'localhost.evil.example', '', '[::1']) {
    assert.equal(hostAllowed(host, { boundHost: '127.0.0.1' }), false, host)
  }
  // 绑定通配地址时允许局域网 IP 字面量，但仍拒绝任意域名。
  assert.equal(hostAllowed('192.168.1.5:8687', { boundHost: '0.0.0.0' }), true)
  assert.equal(hostAllowed('evil.example', { boundHost: '0.0.0.0' }), false)
  assert.equal(hostAllowed('localhost:8687', { boundHost: '0.0.0.0' }), true)
  // 绑定具体地址时只认它自己和回环名。
  assert.equal(hostAllowed('192.168.1.5:8687', { boundHost: '192.168.1.5' }), true)
  assert.equal(hostAllowed('192.168.1.6:8687', { boundHost: '192.168.1.5' }), false)

  assert.equal(originAllowed('', '127.0.0.1:8687'), true, '非浏览器客户端不发 Origin')
  assert.equal(originAllowed('http://127.0.0.1:8687', '127.0.0.1:8687'), true)
  assert.equal(originAllowed('http://localhost:8687', '127.0.0.1:8687'), false, '主机名不同就不同源')
  assert.equal(originAllowed('http://127.0.0.1:8688', '127.0.0.1:8687'), false, '端口不同就不同源')
  assert.equal(originAllowed('null', '127.0.0.1:8687'), false, '沙箱 iframe / file:// 的 null origin 拒绝')
  assert.equal(originAllowed('https://evil.example', '127.0.0.1:8687'), false)
  assert.equal(originAllowed('http://127.0.0.1', '127.0.0.1:80'), true, '默认端口不算差异')
  assert.equal(originAllowed('http://[::1]:8687', '[::1]:8687'), true)

  assert.deepEqual(checkRequestBoundary({ host: '', origin: '' }), {
    ok: false,
    status: 400,
    error: 'missing Host header',
  })
  const rebound = checkRequestBoundary({ method: 'GET', host: 'evil.example:8687', origin: '', boundHost: '127.0.0.1' })
  assert.equal(rebound.ok, false)
  assert.equal(rebound.status, 403)
  const cross = checkRequestBoundary({ method: 'POST', host: '127.0.0.1:8687', origin: 'http://evil.example', boundHost: '127.0.0.1' })
  assert.equal(cross.ok, false)
  assert.match(cross.error, /cross-origin POST rejected/)
  const same = checkRequestBoundary({ method: 'POST', host: '127.0.0.1:8687', origin: 'http://127.0.0.1:8687', boundHost: '127.0.0.1' })
  assert.equal(same.ok, true)
  assert.equal(constantTimeEqual('abc', 'abc'), true)
  assert.equal(constantTimeEqual('abc', 'abd'), false)
  assert.equal(constantTimeEqual('', 'abc'), false)
})

await check('web boundary: 认证失败节流到上限锁定，成功与过期都会解锁', () => {
  const throttle = createAuthThrottle({ windowMs: 1000, maxFailures: 3, lockMs: 5000 })
  assert.equal(throttle.check('1.2.3.4', 0).blocked, false)
  assert.equal(throttle.fail('1.2.3.4', 0).blocked, false)
  assert.equal(throttle.fail('1.2.3.4', 100).blocked, false)
  assert.equal(throttle.fail('1.2.3.4', 200).blocked, true)
  assert.deepEqual(throttle.check('1.2.3.4', 200), { blocked: true, retryAfterSec: 5 })
  assert.equal(throttle.check('5.6.7.8', 200).blocked, false, '别的客户端不受牵连')
  assert.equal(throttle.check('1.2.3.4', 5200).blocked, false, '锁过期自动解除')

  // 成功一次清零：两次失败后登录成功，再失败一次不该锁。
  throttle.fail('9.9.9.9', 0)
  throttle.fail('9.9.9.9', 100)
  throttle.succeed('9.9.9.9')
  assert.equal(throttle.fail('9.9.9.9', 200).blocked, false)
  // 窗口滑过后重新计数。
  assert.equal(throttle.fail('9.9.9.9', 5000).blocked, false)
  assert.equal(throttle.fail('9.9.9.9', 5000).blocked, false)
})

await check('web boundary: 服务器拒绝伪造 Host 与跨站写，写请求不认 query token，错误 auth 会锁定', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-web-boundary-'))
  const previousQuiet = process.env.GEINI_WEB_QUIET
  process.env.GEINI_WEB_QUIET = '1'
  const server = await startGeiniWebServer({ cwd: dir, config: testConfig(), runtime: runtime(), port: 0, token: 's3cret' })
  try {
    // 伪造 Host（DNS rebinding）：即便带着正确 token 也 403。
    const rebound = await rawRequest({
      port: server.port,
      path: '/api/state',
      headers: { host: 'evil.example:8687', authorization: 'Bearer s3cret' },
    })
    assert.equal(rebound.status, 403)
    assert.match(rebound.body, /host not allowed/)

    const hostHeader = `127.0.0.1:${server.port}`
    const cross = await fetch(`${server.url}/api/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer s3cret', origin: 'http://evil.example' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(cross.status, 403, '跨站 Origin 的写请求被拒绝')
    const nullOrigin = await fetch(`${server.url}/api/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer s3cret', origin: 'null' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(nullOrigin.status, 403)
    const sameOrigin = await fetch(`${server.url}/api/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer s3cret', origin: `http://${hostHeader}` },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(sameOrigin.status, 200, '同源写请求照常放行')

    // 写请求只认 Authorization 头；GET/SSE 仍接受 ?token=。
    const queryPost = await fetch(`${server.url}/api/mode?token=s3cret`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(queryPost.status, 401)
    assert.equal((await fetch(`${server.url}/api/state?token=s3cret`)).status, 200)

    // 连续 10 次错误 token 后锁定：429 + Retry-After；正确 token 仍可用。
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await fetch(`${server.url}/api/state?token=wrong-${i}`)).status, 401)
    }
    const locked = await fetch(`${server.url}/api/state?token=wrong-again`)
    assert.equal(locked.status, 429)
    assert.ok(Number(locked.headers.get('retry-after')) >= 1)
    assert.equal((await fetch(`${server.url}/api/state`, { headers: { authorization: 'Bearer s3cret' } })).status, 200)
  } finally {
    await server.close()
    if (previousQuiet === undefined) delete process.env.GEINI_WEB_QUIET
    else process.env.GEINI_WEB_QUIET = previousQuiet
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

await check('web boundary: 无 token 的 loopback 服务同样拒绝跨站写与伪造 Host，并写审计行', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-web-boundary-local-'))
  const previousQuiet = process.env.GEINI_WEB_QUIET
  delete process.env.GEINI_WEB_QUIET
  const server = await startGeiniWebServer({ cwd: dir, config: testConfig(), runtime: runtime(), port: 0 })
  const captured = []
  const originalWrite = process.stderr.write.bind(process.stderr)
  process.stderr.write = (chunk, ...rest) => {
    captured.push(String(chunk))
    return originalWrite(chunk, ...rest)
  }
  try {
    const cross = await fetch(`${server.url}/api/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(cross.status, 403)
    const rebound = await rawRequest({ port: server.port, path: '/api/state', headers: { host: 'evil.example' } })
    assert.equal(rebound.status, 403)
    const ok = await fetch(`${server.url}/api/state`)
    assert.equal(ok.status, 200)
    // 同机非浏览器客户端（无 Origin）的写请求照常放行。
    const plain = await fetch(`${server.url}/api/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(plain.status, 200)
    const log = captured.join('')
    assert.match(log, /\[web\] reject POST \/api\/mode/)
    assert.match(log, /\[web\] reject GET \/api\/state/)
  } finally {
    process.stderr.write = originalWrite
    await server.close()
    if (previousQuiet === undefined) delete process.env.GEINI_WEB_QUIET
    else process.env.GEINI_WEB_QUIET = previousQuiet
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

await check('web boundary: 畸形 URI/null 字节/非法 Host 返回 4xx 不泄露路径，伪造 XFF 不能绕过 429 锁定且审计不含 token', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'b21-web-boundary-'))
  process.env.GEINI_WEB_QUIET = '1'
  const server = await startGeiniWebServer({ cwd: dir, config: testConfig(), runtime: runtime(), host: '0.0.0.0', port: 0, token: 'b21-topsecret' })
  const audit = []
  const prevWrite = process.stderr.write.bind(process.stderr)
  delete process.env.GEINI_WEB_QUIET
  process.stderr.write = (chunk, ...rest) => { audit.push(String(chunk)); return prevWrite(chunk, ...rest) }
  try {
    const good = 'Bearer b21-topsecret'
    for (const p of ['/%', '/%E0%A4%A']) {
      const r = await rawRequest({ port: server.port, path: p, headers: { authorization: good } })
      assert.equal(r.status, 400, `${p} 应返回 400：${r.status}`)
    }
    for (const p of ['/%00', '/app.ts%00.js']) {
      const r = await rawRequest({ port: server.port, path: p, headers: { authorization: good } })
      assert.equal(r.status, 400, `${p} 应返回 400：${r.status}`)
      assert.doesNotMatch(r.body, /geini-work_ts|Received|web\\\\/i, 'null 字节错误不泄露服务器内部绝对路径')
    }
    for (const host of ['[::1', 'bad host value']) {
      const r = await rawRequest({ port: server.port, path: '/api/state', headers: { host, authorization: good } })
      assert.ok(r.status === 400 || r.status === 403, `非法 Host ${host} 返回 4xx 而非 500，实际 ${r.status}`)
    }
    for (const p of ['/core/%2e%2e%2fpackage.json', '/%2f..%2fpackage.json', '/core/%00']) {
      const r = await rawRequest({ port: server.port, path: p, headers: { authorization: good } })
      assert.ok(r.status >= 400 && r.status < 500, `${p} 返回 4xx，实际 ${r.status}`)
    }

    for (let i = 0; i < 10; i += 1) {
      const r = await rawRequest({
        port: server.port,
        path: '/api/state',
        headers: { authorization: `Bearer wrong-token-${i}`, 'x-forwarded-for': `203.0.113.${i}` },
      })
      assert.equal(r.status, 401)
    }
    const locked = await rawRequest({
      port: server.port,
      path: '/api/state',
      headers: { authorization: 'Bearer wrong-token-last', 'x-forwarded-for': '198.51.100.99' },
    })
    assert.equal(locked.status, 429, '伪造 X-Forwarded-For 每次换 IP 仍按真实连接来源锁定')
    assert.ok(Number(locked.headers['retry-after']) >= 1, '429 带 Retry-After')
    const log = audit.join('')
    assert.ok(!log.includes('b21-topsecret') && !log.includes('wrong-token-0') && !log.includes('wrong-token-last'), '审计日志不含任何 token')
  } finally {
    process.stderr.write = prevWrite
    process.env.GEINI_WEB_QUIET = '1'
    await server.close()
    delete process.env.GEINI_WEB_QUIET
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1