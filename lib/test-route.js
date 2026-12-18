// Same-origin HTTP route for the settings page's "test announcement".
//
// The route is mounted on the Harness web server and accepts only requests that
// a page on this same origin can make, so another site cannot drive the
// speaker through the user's browser.

/** Route prefix; one route belongs to this plugin only. */
export const BASE_PATH = '/dsh-xiaoai-announcer'

/** Text the route accepts, in characters; the settings page caps input at 80. */
export const MAX_TEST_TEXT = 120
/** Kinds a test may ask for; each maps to one configured phrase field. */
export const TEST_KINDS = new Set(['completed', 'subtasks-finished', 'approval', 'question', 'failed'])

/**
 * Whether a request comes from this origin.
 *
 * A same-origin POST from a browser always carries an Origin header equal to
 * Host. A cross-site request carries the attacker's origin. A request without
 * Origin (a local curl) is accepted on loopback only.
 *
 * @param {object} request Node-style request object.
 * @returns {boolean} whether to answer the request.
 */
export function sameOrigin(request) {
  const headers = request.headers ?? {}
  if (headers['sec-fetch-site'] === 'cross-site') return false
  const host = headers.host
  const origin = headers.origin
  if (origin === undefined) {
    return host === undefined || loopbackAuthority(host)
  }
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    return false
  }
  if (host === undefined) return loopbackHostname(originUrl.hostname)
  if (originUrl.host === host) return true
  if (originUrl.port === '' && loopbackAuthority(host)) {
    return originUrl.hostname === hostnameOf(host)
  }
  return false
}

function hostnameOf(authority) {
  return authority.startsWith('[')
    ? authority.slice(1, authority.indexOf(']'))
    : authority.split(':')[0]
}

function loopbackHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

function loopbackAuthority(authority) {
  return loopbackHostname(hostnameOf(authority))
}

/** Answer one request with a JSON body; shared with the login routes. */
export function sendJson(response, status, body) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

/** Read a JSON body of bounded size; rejects anything larger or malformed. */
async function readJson(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > 4096) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('body is not JSON')
  }
}

/**
 * Register the test route.
 *
 * @param {object} webServer Harness web server.
 * @param {(kind: string, text: string) => Promise<{ok: boolean, error?: string}>} speak
 *   Speaks one test phrase through the same helper the events use.
 * @returns {() => void} disposer that unregisters the route.
 */
export function registerRoutes(webServer, speak) {
  const disposer = webServer.register({
    kind: 'exact',
    path: `${BASE_PATH}/test`,
    // DSH 0.3 makes web routes authenticated by default. This route is called
    // by a same-origin fetch from the settings page, which carries no Harness
    // API credentials, so it opts out of the built-in gate and guards itself
    // with sameOrigin() below (the same rule that applied on DSH 0.2).
    auth: 'anonymous',
    handler: async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      if (!sameOrigin(request)) {
        sendJson(response, 403, { ok: false, error: 'cross-origin request refused' })
        return
      }
      try {
        const body = await readJson(request)
        const kind = typeof body.kind === 'string' ? body.kind : ''
        const text = typeof body.text === 'string' ? body.text : ''
        if (!TEST_KINDS.has(kind)) {
          sendJson(response, 400, { ok: false, error: 'unknown announcement kind' })
          return
        }
        if (text.length > MAX_TEST_TEXT) {
          sendJson(response, 400, { ok: false, error: 'text too long' })
          return
        }
        sendJson(response, 200, await speak(kind, text))
      } catch (error) {
        sendJson(response, 500, { ok: false, error: String(error?.message ?? error) })
      }
    },
  })
  return () => disposer()
}
