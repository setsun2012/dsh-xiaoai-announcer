// Offline tests for the sign-in routes. No network: the routes are driven with
// request and response stand-ins and a fake xiaomi module.
import assert from 'node:assert/strict'
import test from 'node:test'

import { registerLoginRoutes } from '../lib/login-route.js'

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

/** A fake xiaomi module backed by a temp directory. */
function fakeXiaomi() {
  const files = new Map()
  return {
    files,
    loadConfig: () => files.get('config.json') ?? null,
    loadToken: () => files.get('.mi.token') ?? null,
    saveToken: (_dir, token) => files.set('.mi.token', token),
    saveConfig: (_dir, config) => files.set('config.json', config),
    signOut: () => { files.delete('.mi.token'); files.delete('config.json') },
    qrStart: async () => ({ qr: 'https://qr', loginUrl: 'https://login', lp: 'https://lp', timeout: 300, deviceId: 'DEV' }),
    qrWait: async () => ({ userId: '1001', passToken: 'PT' }),
    minaTokenFromPassToken: async () => ({ deviceId: 'DEV', userId: '1001', passToken: 'PT', micoapi: ['S', 'svc'] }),
    deviceList: async () => ({ devices: [{ deviceID: 'd1', name: '客厅', hardware: 'OH2P', miotDID: '1' }], token: {} }),
  }
}

function harness() {
  const routes = new Map()
  const policies = new Map()
  const xiaomi = fakeXiaomi()
  const dispose = registerLoginRoutes({
    register: (route) => {
      routes.set(route.path, route.handler)
      policies.set(route.path, { kind: route.kind, auth: route.auth })
      return () => {}
    },
  }, xiaomi, 'C:\\data')
  // Node hands request headers over in lowercase keys.
  const origin = { origin: 'http://127.0.0.1:5000', host: '127.0.0.1:5000' }
  return { routes, xiaomi, dispose, origin, policies }
}

test('every login route opts out of the DSH 0.3 auth gate and guards its own origin', () => {
  const { policies, dispose } = harness()
  assert.equal(policies.size, 6)
  for (const [path, policy] of policies) {
    assert.equal(policy.kind, 'exact', path)
    assert.equal(policy.auth, 'anonymous', path)
  }
  dispose()
})

test('signout deletes exactly the stored session and reports it', async () => {
  const { routes, xiaomi, origin, dispose } = harness()
  xiaomi.files.set('.mi.token', { userId: '1001' })
  xiaomi.files.set('config.json', { device_id: 'd1' })

  let res = response()
  await routes.get('/dsh-xiaoai-announcer/login/status')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.json().ready, true)

  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/signout')(request({ headers: origin }), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().ok, true)
  assert.equal(xiaomi.files.size, 0, 'both stored files are gone')

  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/status')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.json().ready, false)
  dispose()
})

test('signout refuses cross-origin requests', async () => {
  const { routes, xiaomi, origin, dispose } = harness()
  xiaomi.files.set('.mi.token', { userId: '1001' })
  const res = response()
  await routes.get('/dsh-xiaoai-announcer/login/signout')(
    request({ headers: { origin: 'http://evil.example', host: '127.0.0.1:5000' } }), res)
  assert.equal(res.status, 403)
  assert.equal(xiaomi.files.size, 1, 'the stored session survives a refused signout')
  dispose()
})

test('the full QR flow stores the token and the speaker choice', async () => {
  const { routes, xiaomi, origin, dispose } = harness()

  let res = response()
  await routes.get('/dsh-xiaoai-announcer/login/qr')(request({ headers: origin }), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().qr, '/dsh-xiaoai-announcer/login/qr/image')

  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/qr/wait')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.status, 200)
  const devices = res.json().devices
  assert.equal(devices.length, 1)
  assert.equal(devices[0].deviceID, 'd1')
  assert.ok(xiaomi.files.has('.mi.token'), 'the token is stored as soon as the scan is confirmed')

  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/finish')(
    request({ headers: origin, body: { deviceID: 'd1' } }), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().ok, true)
  assert.equal(xiaomi.files.get('config.json').device_id, 'd1')

  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/finish')(
    request({ headers: origin, body: { deviceID: 'unknown' } }), res)
  assert.equal(res.status, 400, 'a speaker outside the confirmed list is refused')
  dispose()
})

test('the status route reports when the session can no longer renew itself', async () => {
  const { routes, origin, dispose } = harness()
  const { noteAuthExhausted, noteAuthRecovered } = await import('../lib/login-route.js')
  let res = response()
  await routes.get('/dsh-xiaoai-announcer/login/status')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.json().needsRelogin, false)

  noteAuthExhausted()
  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/status')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.json().needsRelogin, true)

  noteAuthRecovered()
  res = response()
  await routes.get('/dsh-xiaoai-announcer/login/status')(request({ method: 'GET', headers: origin }), res)
  assert.equal(res.json().needsRelogin, false)
  dispose()
})
