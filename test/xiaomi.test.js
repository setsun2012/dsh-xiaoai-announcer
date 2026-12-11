// Offline tests for the Xiaomi wire client. The global fetch is replaced by an
// in-memory router; no request leaves the process.
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  minaTokenFromPassToken,
  parseBody,
  randomId,
  speak,
  deviceList,
  fetchFollowing,
} from '../lib/xiaomi.js'

function jsonResponse(body, { status = 200, headers = {}, plain = false } = {}) {
  // Account endpoints answer behind the `&&&START&&&` guard; MiNA answers
  // plain JSON, as the live service was observed to do.
  const text = typeof body === 'string'
    ? body
    : plain ? JSON.stringify(body) : `&&&START&&&${JSON.stringify(body)}`
  return {
    status,
    headers: {
      get: (name) => headers[name.toLowerCase()] ?? null,
      getSetCookie: () => headers['set-cookie'] ?? [],
      ...headers,
    },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    ok: status >= 200 && status < 300,
  }
}

/** Install an in-memory fetch router; returns the call log and a restore. */
function mockFetch(router) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url)
    calls.push({ url: target, init })
    const handler = router.find((route) => route.match.test(target))
    if (handler === undefined) throw new Error(`unmocked ${target}`)
    return handler.handle(target, init, calls)
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

test('parseBody strips the guard prefix and rejects anything else', () => {
  assert.deepEqual(parseBody('&&&START&&&{"a":1}'), { a: 1 })
  assert.deepEqual(parseBody('{"a":1}'), { a: 1 })
  assert.throws(() => parseBody('not json'))
})

test('randomId has the asked length and alphabet', () => {
  const id = randomId(30)
  assert.equal(id.length, 30)
  assert.match(id, /^[A-Za-z0-9]+$/)
})

test('fetchFollowing collects Set-Cookie across redirect hops', async () => {
  const { calls, restore } = mockFetch([
    {
      match: /\/first$/,
      handle: () => jsonResponse('', {
        status: 302,
        headers: { location: 'https://example.com/second', 'set-cookie': ['a=1; Path=/'] },
      }),
    },
    {
      match: /\/second$/,
      handle: () => jsonResponse('', {
        status: 200,
        headers: { 'set-cookie': ['serviceToken=tok; Path=/'] },
      }),
    },
  ])
  try {
    const { response, jar } = await fetchFollowing('https://example.com/first', {})
    assert.equal(response.status, 200)
    assert.equal(jar.a, '1')
    assert.equal(jar.serviceToken, 'tok')
    assert.equal(calls.length, 2)
  } finally {
    restore()
  }
})

test('minaTokenFromPassToken signs the STS call and returns miservice token shape', async () => {
  const { calls, restore } = mockFetch([
    {
      match: /pass\/serviceLogin\?sid=micoapi/,
      handle: (url, init) => {
        assert.match(init.headers.Cookie, /userId=1001/)
        assert.match(init.headers.Cookie, /passToken=PT/)
        return jsonResponse({
          code: 0,
          userId: 1001,
          passToken: 'PT',
          location: 'https://api2.mina.mi.com/sts?nonce=N&ssecurity=S',
          nonce: 'N',
          ssecurity: 'S',
        })
      },
    },
    {
      match: /api2\.mina\.mi\.com\/sts/,
      handle: (url) => {
        // The clientSign is the base64 SHA-1 of `nonce=<nonce>&<ssecurity>`.
        assert.match(url, /clientSign=[^&]+/)
        return jsonResponse('', {
          status: 200,
          headers: { 'set-cookie': ['serviceToken=svc; Path=/'] },
        })
      },
    },
  ])
  try {
    const token = await minaTokenFromPassToken('1001', 'PT', 'DEV')
    assert.equal(token.userId, '1001')
    assert.equal(token.passToken, 'PT')
    assert.equal(token.deviceId, 'DEV')
    assert.deepEqual(token.micoapi, ['S', 'svc'])
    assert.equal(calls.length, 2)
  } finally {
    restore()
  }
})

test('a nonce too large for float64 is signed with its exact digits', async () => {
  // JSON.parse rounds this to ...258000; the signature must use the exact
  // digits or the sts endpoint answers 401.
  const exact = '4773525452638258123'
  const { calls, restore } = mockFetch([
    {
      match: /pass\/serviceLogin\?sid=micoapi/,
      handle: () => jsonResponse(
        `&&&START&&&{"code":0,"userId":1001,"passToken":"PT","nonce":${exact},"ssecurity":"S","location":"https://api2.mina.mi.com/sts?nonce=x"}`,
      ),
    },
    {
      match: /api2\.mina\.mi\.com\/sts/,
      handle: (url) => {
        // The sign is over the EXACT digits; a float64-rounded nonce would
        // produce a different clientSign. Recompute it here to compare.
        const sent = decodeURIComponent(url.split('clientSign=')[1])
        const expected = createHash('sha1').update(`nonce=${exact}&S`).digest('base64')
        assert.equal(sent, expected)
        return jsonResponse('', {
          status: 200,
          headers: { 'set-cookie': ['serviceToken=svc; Path=/'] },
        })
      },
    },
  ])
  try {
    const token = await minaTokenFromPassToken('1001', 'PT', 'DEV')
    assert.equal(token.micoapi[1], 'svc')
    assert.equal(calls.length, 2)
  } finally {
    restore()
  }
})

test('a refused passToken fails with the server code', async () => {
  const { restore } = mockFetch([
    {
      match: /pass\/serviceLogin\?sid=micoapi/,
      handle: () => jsonResponse({ code: 70016, description: 'refused' }),
    },
  ])
  try {
    await assert.rejects(() => minaTokenFromPassToken('1001', 'bad', 'DEV'), /70016/)
  } finally {
    restore()
  }
})

const token = { deviceId: 'DEV', userId: '1001', passToken: 'PT', micoapi: ['S', 'svc'] }

test('deviceList answers the speaker list', async () => {
  const { calls, restore } = mockFetch([
    {
      match: /admin\/v2\/device_list/,
      handle: (url, init) => {
        assert.match(url, /requestId=app_ios_/)
        assert.match(init.headers.Cookie, /serviceToken=svc/)
        return jsonResponse({ code: 0, data: [{ deviceID: 'd1', name: '客厅', hardware: 'OH2P' }] }, { plain: true })
      },
    },
  ])
  try {
    const { devices } = await deviceList(token)
    assert.equal(devices[0].deviceID, 'd1')
    assert.equal(calls.length, 1)
  } finally {
    restore()
  }
})

test('speak posts the ubus text_to_speech call and reports ok', async () => {
  const { calls, restore } = mockFetch([
    {
      match: /remote\/ubus/,
      handle: (url, init) => {
        assert.equal(init.method, 'POST')
        const form = new URLSearchParams(init.body)
        assert.equal(form.get('method'), 'text_to_speech')
        assert.equal(form.get('path'), 'mibrain')
        assert.equal(form.get('deviceId'), 'd1')
        assert.deepEqual(JSON.parse(form.get('message')), { text: '你好' })
        return jsonResponse({ code: 0 }, { plain: true })
      },
    },
  ])
  try {
    const result = await speak(token, 'd1', '你好')
    assert.equal(result.ok, true)
    assert.equal(calls.length, 1)
  } finally {
    restore()
  }
})

test('a refused service token is refreshed once through the passToken', async () => {
  let refusals = 0
  const { calls, restore } = mockFetch([
    {
      match: /remote\/ubus/,
      handle: () => {
        refusals += 1
        // The stored token is refused; the refreshed one is accepted.
        return jsonResponse(refusals === 1
          ? { code: 401, message: 'auth error' }
          : { code: 0 }, { plain: true })
      },
    },
    {
      match: /pass\/serviceLogin\?sid=micoapi/,
      handle: () => jsonResponse({
        code: 0,
        userId: 1001,
        passToken: 'PT',
        location: 'https://api2.mina.mi.com/sts?nonce=N&ssecurity=S2',
        nonce: 'N',
        ssecurity: 'S2',
      }),
    },
    {
      match: /api2\.mina\.mi\.com\/sts/,
      handle: () => jsonResponse('', {
        status: 200,
        headers: { 'set-cookie': ['serviceToken=svc2; Path=/'] },
      }),
    },
  ])
  try {
    const result = await speak(token, 'd1', '你好')
    assert.equal(result.ok, true)
    assert.equal(result.token.micoapi[1], 'svc2', 'the refreshed token is returned for keeping')
    assert.equal(calls.filter((call) => /remote\/ubus/.test(call.url)).length, 2)
  } finally {
    restore()
  }
})

test('a refusal without a stored passToken is not refreshed', async () => {
  const bare = { deviceId: 'DEV', userId: '1001', micoapi: ['S', 'svc'] }
  const { calls, restore } = mockFetch([
    {
      match: /remote\/ubus/,
      handle: () => jsonResponse({ code: 401, message: 'auth error' }, { plain: true }),
    },
  ])
  try {
    const result = await speak(bare, 'd1', '你好')
    assert.equal(result.ok, false)
    assert.equal(result.auth, true, 'an auth refusal without a passToken means relogin')
    assert.equal(calls.length, 1)
  } finally {
    restore()
  }
})

test('a non-auth refusal is not marked as needing relogin', async () => {
  const { restore } = mockFetch([
    {
      match: /remote\/ubus/,
      handle: () => jsonResponse({ code: -1, message: 'device offline' }, { plain: true }),
    },
  ])
  try {
    const result = await speak(token, 'd1', '你好')
    assert.equal(result.ok, false)
    assert.equal(result.auth, false)
  } finally {
    restore()
  }
})
