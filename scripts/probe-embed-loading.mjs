// node scripts/probe-embed-loading.mjs — 本地 HTTP 桩，不依赖真实模型或生产桶。
import { ISOLATED_ROOT } from './isolated-env.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test, after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { EmbedClient, closeEmbedTransport } from '../lib/embed.js'
import { embedHealth } from '../lib/embed-health.js'
import { BLOCK_CLOSE, renderRecallNotice } from '../lib/render.js'

const loading = { error: { message: 'Loading model', type: 'unavailable_error', code: 503 } }
const requests = []
let respond
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  requests.push([req.url, JSON.parse(body)])
  const [status, data] = respond(requests.length, req.url)
  res.writeHead(status).end(typeof data === 'string' ? data : JSON.stringify(data))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
after(() => {
  closeEmbedTransport()
  server.close()
})
const endpoint = { apiUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'local', model: 'test' }
const success = [200, { data: [{ index: 0, embedding: [1, 0] }] }]
function client(handler, options = {}) {
  requests.length = 0
  embedHealth.reset()
  respond = handler
  return new EmbedClient({
    ...endpoint, dimension: 2, timeoutMs: 3000,
    cachePath: join(ISOLATED_ROOT, `loading-${randomUUID()}.bin`), ...options,
  })
}

test('两次加载中后恢复：原批次重发、缓存命中，不跳闸、不报警', async () => {
  const c = client(n => n <= 2 ? [503, loading] : success)
  const [vec] = await c.embed(['cold'])
  assert.deepEqual([...vec], [1, 0])
  await c.embed(['cold'])
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[0], requests[2])
  assert.equal(c.breaker.consecutiveFailures, 0)
  assert.equal(c.lastError, null)
  assert.equal(embedHealth.pending(), null)
  await c.flushCache()
})

test('加载不结束：退避和请求共用短超时，单次失败只记一笔', async () => {
  const c = client(() => [503, loading])
  await assert.rejects(c.embed(['timeout'], { timeoutMs: 500 }), /^Error: embed-timeout: .*Loading model/)
  assert.equal(requests.length, 2)
  assert.equal(c.breaker.consecutiveFailures, 1)
  assert.equal(embedHealth.snapshot().counters['all-failed'], 1)
  assert.match(embedHealth.snapshot().events[0].hint, /模型加载中/)
  assert.equal(embedHealth.pending(), null) // all-failed 只走召回通知，不重复播报。
  assert.match(renderRecallNotice(c.lastError, 'ws', 1), /模型加载中/)
})

test('普通 503、非 JSON 和其他状态码不触发加载重试', async () => {
  for (const [status, error] of [
    [503, { error: { ...loading.error, message: 'busy' } }],
    [503, { error: { ...loading.error, type: 'other' } }],
    [503, 'unavailable'], [400, loading],
  ]) {
    const c = client(() => [status, error])
    await assert.rejects(c.embed(['failed']), new RegExp(`embed-http-${status}:`))
    assert.equal(requests.length, 1)
    assert.doesNotMatch(renderRecallNotice(`embed-failed: ${c.lastError}`, 'ws', 1), /模型加载中/)
  }
})

test('加载中转真实故障：按原逻辑回退，不重复发送主请求', async () => {
  const c = client((n, url) => url.startsWith('/backup/') ? success : n === 1 ? [503, loading] : [500, 'fault'],
    { fallback: { ...endpoint, apiUrl: endpoint.apiUrl + '/backup' } })
  await c.embed(['fallback'])
  assert.deepEqual(requests.map(([url]) => url), ['/v1/embeddings', '/v1/embeddings', '/backup/v1/embeddings'])
  assert.equal(c.breaker.consecutiveFailures, 1)
  assert.equal(embedHealth.pending()?.kind, 'failover')
  await c.flushCache()
})

test('端点不可用时，召回通知仍能离线区分加载与普通超时', () => {
  const cold = renderRecallNotice(`embed-failed: embed-http-503: ${JSON.stringify(loading)}`, 'ws', 1)
  const slow = renderRecallNotice('embed-timeout: timeout', 'ws', 2)
  assert.match(cold, /模型加载中/)
  assert.doesNotMatch(slow, /模型加载中/)
  assert.match(slow, /\/health.*\/v1\/embeddings/)
  for (const text of [cold, slow]) {
    assert.ok(!text.includes(BLOCK_CLOSE))
    assert.match(text, /memo_recall/)
  }
})

test('doctor 直测一次报告加载中，不把 503 误诊为模型名错误', async () => {
  requests.length = 0
  respond = () => [503, loading]
  const doctor = fileURLToPath(new URL('./doctor.mjs', import.meta.url))
  await assert.rejects(promisify(execFile)(process.execPath, [doctor], {
    env: { ...process.env, MEMO_EMBED_URL: endpoint.apiUrl, MEMO_EMBED_API_KEY: 'local' },
    timeout: 30000,
  }), error => {
    assert.equal(error.code, 1)
    assert.match(error.stdout, /HTTP 503.*\s+端点已响应.*模型加载中/)
    return true
  })
  assert.equal(requests.length, 1)
})
