// Offline tests for the settings page's test route. No network: the handler is
// driven with plain request and response stand-ins.
import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_TEST_TEXT, registerRoutes, sameOrigin } from '../lib/test-route.js'

function request({ method = 'POST', headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    headers,
    async *[Symbol.asyncIterator]() { yield* chunks },
  }
}

function response() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers) },
    end(payload) { this.body = payload ?? '' },
    json() { return JSON.parse(this.body || '{}') },
  }
}

/** Register the route against a fake web server and return its handler. */
function handlerFor(speak) {
  let registered
  registerRoutes({ register: (route) => { registered = route; return () => {} } }, speak)
  return registered.handler
}

test('the route opts out of the web server auth gate and keeps its own origin guard', () => {
  let registered
  registerRoutes({ register: (route) => { registered = route; return () => {} } }, async () => ({ ok: true }))
  // DSH 0.3 gates routes behind its browser session by default; the page's
  // same-origin fetch relies on this plugin's explicit policy and sameOrigin().
  assert.equal(registered.kind, 'exact')
  assert.equal(registered.path, '/dsh-xiaoai-announcer/test')
  assert.equal(registered.auth, 'anonymous')
})

test('same-origin requests pass and cross-site ones are refused', () => {
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:5000', origin: 'http://127.0.0.1:5000' } }), true)
  assert.equal(sameOrigin({ headers: { host: 'example.com', origin: 'https://example.com' } }), true)
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:5000' } }), true, 'local curl without Origin')
  // The attacker's own origin differs from Host.
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:5000', origin: 'http://evil.example' } }), false)
  // Browsers label a cross-site request; that alone is enough to refuse it.
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:5000', 'sec-fetch-site': 'cross-site' } }), false)
})

test('the route speaks the requested text and reports the outcome', async () => {
  const calls = []
  const handler = handlerFor(async (kind, text) => {
    calls.push({ kind, text })
    return { ok: true }
  })
  const res = response()
  await handler(request({ body: { kind: 'approval', text: '测试一下' } }), res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { ok: true })
  assert.deepEqual(calls, [{ kind: 'approval', text: '测试一下' }])
})

test('a failed announcement is reported, not hidden behind a 200', async () => {
  const handler = handlerFor(async () => ({ ok: false, error: 'helper timed out' }))
  const res = response()
  await handler(request({ body: { kind: 'completed', text: 'x' } }), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().ok, false)
  assert.equal(res.json().error, 'helper timed out')
})

test('unknown kinds, over-long text and the wrong method are refused', async () => {
  const spoken = []
  const handler = handlerFor(async (kind, text) => { spoken.push(text); return { ok: true } })

  let res = response()
  await handler(request({ body: { kind: 'shell-command', text: 'x' } }), res)
  assert.equal(res.status, 400)

  res = response()
  await handler(request({ body: { kind: 'completed', text: 'x'.repeat(MAX_TEST_TEXT + 1) } }), res)
  assert.equal(res.status, 400)

  res = response()
  await handler(request({ method: 'GET' }), res)
  assert.equal(res.status, 405)

  assert.deepEqual(spoken, [], 'nothing may reach the speaker for a refused request')
})

test('a cross-site request is refused before it reaches the speaker', async () => {
  const spoken = []
  const handler = handlerFor(async (kind, text) => { spoken.push(text); return { ok: true } })
  const res = response()
  await handler(request({
    headers: { host: '127.0.0.1:5000', origin: 'http://evil.example' },
    body: { kind: 'completed', text: 'x' },
  }), res)
  assert.equal(res.status, 403)
  assert.deepEqual(spoken, [])
})
