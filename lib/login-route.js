// Same-origin login routes for the settings page's guided sign-in.
//
// One sign-in at a time: a `start` overwrites the previous session. The
// long-polling URL and every credential stay server-side; the page only ever
// sees the QR image (proxied through the host), the browser login URL, the
// speaker list and an ok/error outcome.

import { sameOrigin, sendJson } from './test-route.js'
import { deviceList, minaTokenFromPassToken, qrStart, qrWait, saveToken } from './xiaomi.js'

export const BASE_PATH = '/dsh-xiaoai-announcer'

/**
 * Whether the last announcement found the stored session unable to renew
 * itself. The status route reports it so the settings page can ask for a
 * fresh sign-in; it clears on the next successful speak or sign-in.
 */
let authExhausted = false

/** A delivery failed because the stored session can no longer renew itself. */
export function noteAuthExhausted() {
  authExhausted = true
}

/** A delivery or sign-in succeeded again. */
export function noteAuthRecovered() {
  authExhausted = false
}

/** The one sign-in session; null when none is open. */
let session = null

/** Forget the current session; called by the disposer on unload. */
export function resetSession() {
  session = null
}

/** One sign-in session's server-side state. Nothing here is sent to the page. */
function openSession() {
  const controller = new AbortController()
  return {
    controller,
    qr: '',
    loginUrl: '',
    deadline: 0,
    deviceId: '',
    lp: '',
    devices: [],
  }
}

async function readJson(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > 4096) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('body is not JSON')
  }
}

/**
 * Register the login routes.
 *
 * @param {object} webServer Harness web server.
 * @param {object} xiaomi the lib/xiaomi.js module (injected for tests).
 * @param {string} dataDir where the token and speaker choice are stored.
 * @returns {() => void} disposer that unregisters the routes and the session.
 */
export function registerLoginRoutes(webServer, xiaomi, dataDir) {
  const disposers = [
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/status`,
      // Settings-page routes: DSH 0.3 defaults web routes to authenticated.
      // They opt out and apply the sameOrigin() guard in each handler instead.
      auth: 'anonymous',
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!sameOrigin(request)) {
          sendJson(response, 403, { ok: false, error: 'cross-origin request refused' })
          return
        }
        const config = xiaomi.loadConfig(dataDir)
        sendJson(response, 200, {
          ok: true,
          ready: config !== null && xiaomi.loadToken(dataDir) !== null,
          device: config === null ? null : { name: config.device_name, hardware: config.hardware },
          // True when the stored session expired and could not renew: the page
          // then asks for a fresh scan instead of showing plain "connected".
          needsRelogin: authExhausted,
        })
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/qr`,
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
          session?.controller.abort()
          session = openSession()
          const started = await xiaomi.qrStart({ signal: session.controller.signal })
          session.qr = started.qr
          session.loginUrl = started.loginUrl
          session.lp = started.lp
          session.deviceId = started.deviceId
          session.deadline = Date.now() + started.timeout * 1000
          sendJson(response, 200, {
            ok: true,
            // The QR image is served by the proxy route below, so the page
            // never needs a cross-origin image load.
            qr: `${BASE_PATH}/login/qr/image`,
            loginUrl: started.loginUrl,
            timeout: started.timeout,
          })
        } catch (error) {
          session = null
          sendJson(response, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/qr/image`,
      auth: 'anonymous',
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!sameOrigin(request) || session === null || session.qr === '') {
          response.writeHead(404, { 'content-type': 'text/plain' })
          response.end('no sign-in session')
          return
        }
        try {
          const image = await fetch(session.qr, { signal: AbortSignal.timeout(15000) })
          if (!image.ok) throw new Error(`qr image status ${image.status}`)
          const bytes = Buffer.from(await image.arrayBuffer())
          response.writeHead(200, {
            'content-type': image.headers.get('content-type') ?? 'image/png',
            'cache-control': 'no-store',
            'content-length': bytes.length,
          })
          response.end(bytes)
        } catch (error) {
          response.writeHead(502, { 'content-type': 'text/plain' })
          response.end(String(error?.message ?? error))
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/qr/wait`,
      auth: 'anonymous',
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!sameOrigin(request)) {
          sendJson(response, 403, { ok: false, error: 'cross-origin request refused' })
          return
        }
        if (session === null || session.lp === '') {
          sendJson(response, 400, { ok: false, error: 'no sign-in session' })
          return
        }
        try {
          const confirmed = await xiaomi.qrWait(session.lp, {
            deadlineMs: Math.max(1000, session.deadline - Date.now()),
            deviceId: session.deviceId,
            signal: session.controller.signal,
          })
          const token = await xiaomi.minaTokenFromPassToken(
            confirmed.userId, confirmed.passToken, session.deviceId,
            { signal: session.controller.signal },
          )
          const { devices } = await xiaomi.deviceList(token, { signal: session.controller.signal })
          xiaomi.saveToken(dataDir, token)
          session.devices = devices
          sendJson(response, 200, {
            ok: true,
            devices: devices.map((device) => ({
              deviceID: device.deviceID,
              name: device.name,
              hardware: device.hardware,
              miotDID: device.miotDID,
            })),
          })
        } catch (error) {
          const expired = /expired|abort/i.test(String(error?.message ?? error))
          sendJson(response, expired ? 200 : 500, expired
            ? { ok: false, error: 'expired' }
            : { ok: false, error: String(error?.message ?? error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/signout`,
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
          // Deletes exactly the stored session and speaker choice. The local
          // deletion does not revoke the session on Xiaomi's side.
          xiaomi.signOut(dataDir)
          session?.controller.abort()
          session = null
          authExhausted = false
          sendJson(response, 200, { ok: true })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${BASE_PATH}/login/finish`,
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
          const chosen = session?.devices.find((device) => device.deviceID === body.deviceID)
          if (chosen === undefined) {
            sendJson(response, 400, { ok: false, error: 'unknown speaker' })
            return
          }
          xiaomi.saveConfig(dataDir, {
            schema: 1,
            device_id: chosen.deviceID,
            device_name: chosen.name,
            hardware: chosen.hardware,
          })
          session = null
          noteAuthRecovered()
          sendJson(response, 200, { ok: true, device: { name: chosen.name, hardware: chosen.hardware } })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    }),
  ]
  return () => {
    session?.controller.abort()
    session = null
    for (const dispose of disposers) {
      try { dispose() } catch {}
    }
  }
}
