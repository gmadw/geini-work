
import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { startWebServer } from '../src/web-server.js'

const root = await mkdtemp(path.join(tmpdir(), 'geini-provider-keys-'))
const registryFile = path.join(root, 'models.json')
const configFile = process.env.GEINI_CONFIG_FILE
const previousRegistry = process.env.GEINI_MODEL_REGISTRY
process.env.GEINI_MODEL_REGISTRY = registryFile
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

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return `http://127.0.0.1:${server.address().port}`
}

async function withHarness(run) {
  const requests = []
  const upstream = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization ?? '', apiKey: req.headers['x-api-key'] ?? '' })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }))
  })
  const baseUrl = await listen(upstream)
  const config = {
    provider: 'openai',
    baseUrl,
    model: 'fixture-model',
    apiKey: 'sk-current-openai',
    mock: true,
    permissionMode: 'default',
  }
  const runtime = { hooks: {}, skills: new Map(), memory: [], plugins: [], commands: {}, extraTools: [], mcp: { clients: [] } }
  const server = await startWebServer({ cwd: root, config, runtime, port: 0 })
  let before = null
  try {
    before = await readFile(configFile, 'utf8')
  } catch {}
  const call = async (url, body) => (await fetch(`${server.url}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).json()
  try {
    await run({ call, requests, baseUrl })
  } finally {
    await server.close()
    await new Promise(resolve => upstream.close(resolve))
    if (before === null) await rm(configFile, { force: true })
    else await writeFile(configFile, before)
  }
}

await check('editing a model to another provider does not inherit the old provider key', async () => {
  await withHarness(async ({ call }) => {
    await call('/api/model-registry', {
      name: 'model-a', provider: 'openai', baseUrl: 'http://a.example/v1', model: 'a', apiKey: 'sk-openai-a', activate: false,
    })
    const same = await call('/api/model-registry', {
      name: 'model-a', provider: 'openai', baseUrl: 'http://a.example/v1', model: 'a', activate: false,
    })
    assert.equal(same.models[0].apiKeySet, true, '同 provider、同端点留空仍沿用本条旧密钥')

    const changed = await call('/api/model-registry', {
      name: 'model-a', provider: 'anthropic', baseUrl: 'http://a.example/v1', model: 'a', activate: false,
    })
    assert.equal(changed.models[0].apiKeySet, false, '跨 provider 不能继承旧密钥')
    const stored = JSON.parse(await readFile(registryFile, 'utf8'))
    assert.equal(stored.models[0].apiKey, '')
  })
})

await check('model discovery only falls back to the key for the same provider and endpoint', async () => {
  await withHarness(async ({ call, requests, baseUrl }) => {
    await call('/api/model-registry', {
      name: 'registered', provider: 'openai', baseUrl, model: 'fixture-model', apiKey: 'sk-registered', activate: false,
    })
    const registered = await call('/api/models', { name: 'registered', provider: 'openai', baseUrl })
    assert.equal(registered.ok, true)
    assert.equal(requests.at(-1).authorization, 'Bearer sk-registered')

    const same = await call('/api/models', { provider: 'openai', baseUrl })
    assert.equal(same.ok, true)
    assert.equal(requests.at(-1).authorization, 'Bearer sk-current-openai')

    const other = await call('/api/models', { provider: 'anthropic', baseUrl })
    assert.equal(other.ok, true)
    assert.equal(requests.at(-1).apiKey, '', '跨 provider 探测不能发送当前 OpenAI 密钥')
  })
})

await check('switching the main provider without a new key clears the old provider key', async () => {
  await withHarness(async ({ call, baseUrl }) => {
    const saved = await call('/api/config', { provider: 'anthropic', baseUrl, model: 'fixture-model' })
    assert.equal(saved.ok, true)
    assert.equal(saved.apiKeySet, false)
    const stored = JSON.parse(await readFile(configFile, 'utf8'))
    assert.equal(stored.apiKey, '')

    await call('/api/config', { provider: 'openai', baseUrl, model: 'fixture-model', apiKey: 'sk-openai-new' })
    const sameProvider = await call('/api/config', { model: 'fixture-model-2' })
    assert.equal(sameProvider.apiKeySet, true, '同 provider 编辑模型时仍保留该 provider 的密钥')
  })
})

await check('provider switch clears the browser key field', async () => {
  // 直接读取项目源码，避免启动完整浏览器；这里验证切换分支本身的明确清空行为。
  const providerSource = await readFile(new URL('../web/provider.js', import.meta.url), 'utf8')
  const body = providerSource.match(/function onTypeChange\(\) \{([\s\S]*?)\n  \}/)?.[1] ?? ''
  assert.match(body, /els\.apiKey\.value = ''/)
})

if (previousRegistry === undefined) delete process.env.GEINI_MODEL_REGISTRY
else process.env.GEINI_MODEL_REGISTRY = previousRegistry
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
