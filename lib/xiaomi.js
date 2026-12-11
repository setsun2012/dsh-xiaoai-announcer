// Pure-Node Xiaomi account and MiNA (XiaoAi speaker) client. No dependencies.
//
// The wire behavior follows miservice 3.0.1 (Python) for the parts that library
// does well, and adds the QR-code sign-in it lacks: the flow published by
// PiotrMachowski/Xiaomi-cloud-tokens-extractor (MIT), `longPolling/loginUrl` →
// scan → long-poll returns userId + passToken → the already-proven passToken
// exchange for a MiNA service token.
//
// Nothing here logs credentials: passToken, serviceToken, ssecurity and the
// long-polling URL never reach a logger or an error message.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const ACCOUNT_BASE = 'https://account.xiaomi.com'
export const MINA_BASE = 'https://api2.mina.mi.com'
const UA_LOGIN = 'APP/com.xiaomi.mihome APPV/11.3.203 iosPassportSDK/4.2.50 iOS/26.3.1 MK/aVBob25lMTcsMg== DEVT/aVBob25l DEVS/aU9T BRA/QXBwbGU= L/zh_CN'
const UA_MINA = 'MiHome/6.0.103 (com.xiaomi.mihome; build:6.0.103.1; iOS 14.4.0) Alamofire/6.0.103 MICO/iOSApp/appStore/6.0.103'

/** One in-flight HTTP request gets this long before it is abandoned. */
const REQUEST_TIMEOUT_MS = 30000
/** One long-poll attempt on the QR endpoint before the retry loop. */
const QR_POLL_TIMEOUT_MS = 65000

/** Strip the account API's `&&&START&&&` guard and parse the JSON body. */
export function parseBody(text) {
  const clean = String(text).replace(/^&&&START&&&/, '')
  return JSON.parse(clean)
}

/** A random id for request correlation, like the app's requestId. */
export function randomId(length = 30) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

/** A stable pseudo device id for the account cookies, like the app's. */
export function pseudoDeviceId() {
  return randomId(16).toUpperCase()
}

/** Combine an optional outer signal with a per-request timeout. */
function timeoutSignal(ms, signal) {
  return signal === undefined
    ? AbortSignal.timeout(ms)
    : AbortSignal.any([signal, AbortSignal.timeout(ms)])
}

/**
 * One request whose redirects are followed by hand, collecting every
 * Set-Cookie on the way. Returns the final response and the collected cookies.
 *
 * `fetch` follows redirects itself but hides intermediate Set-Cookie headers;
 * the service-token exchange sets its cookie on a redirect hop, so the hops
 * must be walked explicitly.
 */
export async function fetchFollowing(url, { method = 'GET', headers = {}, body, signal, maxHops = 5 }) {
  let target = url
  let currentMethod = method
  let currentBody = body
  let currentHeaders = { ...headers }
  const jar = {}
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const response = await fetch(target, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentBody,
      redirect: 'manual',
      signal: timeoutSignal(REQUEST_TIMEOUT_MS, signal),
    })
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]
      const eq = pair.indexOf('=')
      if (eq > 0) jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (location === null) return { response, jar }
      target = new URL(location, target).toString()
      currentMethod = 'GET'
      currentBody = undefined
      currentHeaders = { ...headers }
      delete currentHeaders['content-type']
      continue
    }
    return { response, jar }
  }
  throw new Error('too many redirects')
}

/**
 * Start a QR-code sign-in.
 *
 * @returns {Promise<{qr: string, loginUrl: string, lp: string, timeout: number, deviceId: string}>}
 *   `qr` is Xiaomi's QR image URL, `loginUrl` the same sign-in opened in a
 *   browser, `lp` the long-polling URL to wait on (kept server-side only),
 *   `timeout` the code's validity in seconds, `deviceId` the pseudo device id
 *   the poll must reuse.
 */
export async function qrStart({ signal } = {}) {
  const deviceId = pseudoDeviceId()
  // The account endpoints expect the app SDK marker and a device id cookie,
  // exactly like the phone client presents them.
  const accountCookies = `sdkVersion=accountsdk-18.8.15; deviceId=${deviceId}`
  const query = new URLSearchParams({
    _qrsize: '480',
    qs: '%3Fsid%3Dxiaomiio%26_json%3Dtrue',
    callback: 'https://sts.api.io.mi.com/sts',
    _hasLogo: 'false',
    sid: 'xiaomiio',
    serviceParam: '',
    _locale: 'zh_CN',
    _dc: String(Date.now()),
  })
  const { response } = await fetchFollowing(`${ACCOUNT_BASE}/longPolling/loginUrl?${query}`, {
    headers: { 'User-Agent': UA_LOGIN, Cookie: accountCookies },
    signal,
  })
  if (response.status !== 200) throw new Error(`loginUrl status ${response.status}`)
  const data = parseBody(await response.text())
  if (typeof data.qr !== 'string' || typeof data.lp !== 'string') {
    throw new Error('loginUrl answer incomplete')
  }
  return {
    qr: data.qr,
    loginUrl: typeof data.loginUrl === 'string' ? data.loginUrl : '',
    lp: data.lp,
    timeout: Number(data.timeout) > 0 ? Number(data.timeout) : 180,
    deviceId,
  }
}

/**
 * Wait for the QR code to be scanned and confirmed.
 *
 * The endpoint holds each request open until the scan happens or its own
 * poll window ends; the loop retries until the code's validity is over.
 *
 * @returns {Promise<{userId: string, passToken: string}>} the long-term
 *   account credential the confirmed scan delivered.
 */
export async function qrWait(lp, { deadlineMs = 180000, deviceId, signal } = {}) {
  const started = Date.now()
  const cookies = deviceId === undefined
    ? 'sdkVersion=accountsdk-18.8.15'
    : `sdkVersion=accountsdk-18.8.15; deviceId=${deviceId}`
  for (;;) {
    let response
    try {
      // The endpoint holds the request open until the scan happens or its own
      // poll window ends; it answers 200 with the credential JSON directly,
      // so redirects are not followed here.
      response = await fetch(lp, {
        headers: { 'User-Agent': UA_LOGIN, Cookie: cookies },
        redirect: 'manual',
        signal: timeoutSignal(QR_POLL_TIMEOUT_MS, signal),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      // A poll window that ended without a scan: retry inside the deadline.
      if (Date.now() - started >= deadlineMs) throw new Error('qr code expired')
      continue
    }
    if (response.status === 200) {
      const data = parseBody(await response.text())
      if (String(data.userId) && String(data.passToken)) {
        return { userId: String(data.userId), passToken: String(data.passToken) }
      }
      throw new Error('qr answer incomplete')
    }
    if (Date.now() - started >= deadlineMs) throw new Error('qr code expired')
  }
}

/**
 * Exchange a passToken for a MiNA service token.
 *
 * The passToken sign-in answers the challenge directly with the STS location,
 * nonce and ssecurity; the signed STS call then sets the serviceToken cookie.
 * This is the path verified against the live service.
 *
 * @returns {Promise<object>} a token in miservice's shape:
 *   `{deviceId, userId, passToken, micoapi: [ssecurity, serviceToken]}`.
 */
export async function minaTokenFromPassToken(userId, passToken, deviceId = pseudoDeviceId(), { signal } = {}) {
  const cookies = `sdkVersion=3.9; deviceId=${deviceId}; userId=${userId}; passToken=${passToken}`
  const login = await fetch(`${ACCOUNT_BASE}/pass/serviceLogin?sid=micoapi&_json=true`, {
    headers: { 'User-Agent': UA_LOGIN, Cookie: cookies },
    signal: timeoutSignal(REQUEST_TIMEOUT_MS, signal),
  })
  if (login.status !== 200) throw new Error(`serviceLogin status ${login.status}`)
  const rawBody = await login.text()
  const data = parseBody(rawBody)
  if (data.code !== 0 || !data.location || !data.nonce || !data.ssecurity) {
    throw new Error(data.code === 0 ? 'serviceLogin answer incomplete' : `serviceLogin refused (${data.code})`)
  }
  // The nonce is a JSON number too large for float64: JSON.parse rounds it, and
  // the signature would then be computed over a corrupted value (the sts
  // endpoint answers 401). Read the exact digits from the raw text instead.
  const exactNonce = /"nonce"\s*:\s*"?([0-9]+)"?/.exec(rawBody)?.[1] ?? String(data.nonce)
  const clientSign = createHash('sha1').update(`nonce=${exactNonce}&${data.ssecurity}`).digest('base64')
  // Python's urllib quote leaves '/' unencoded in the base64 sign, and the
  // live service accepts that exact form; encodeURIComponent would turn every
  // '/' into %2F and the signature check fails.
  const encodedSign = encodeURIComponent(clientSign).replace(/%2F/g, '/')
  const separator = data.location.includes('?') ? '&' : '?'
  // The STS call carries no account cookies: the proven Python path sends none
  // to this host (its cookie jar has nothing for the mi.com domain).
  const { jar, response: sts } = await fetchFollowing(`${data.location}${separator}clientSign=${encodedSign}`, {
    headers: { 'User-Agent': UA_LOGIN },
    signal,
  })
  const serviceToken = jar.serviceToken
  if (!serviceToken) {
    // Sanitized diagnostics only: the status, the cookie NAMES received and a
    // short body snippet; never a cookie value, the sign or the passToken.
    const names = Object.keys(jar).join(',') || 'none'
    let snippet = ''
    try {
      const body = (await sts.text()).replace(/\s+/g, ' ').trim()
      if (body.length > 0 && body.length <= 400) snippet = `; body ${body.slice(0, 160)}`
    } catch {}
    throw new Error(`sts did not deliver a service token (status ${sts.status}, cookies ${names}${snippet})`)
  }
  return {
    deviceId,
    userId: String(data.userId ?? userId),
    passToken: String(data.passToken ?? passToken),
    micoapi: [String(data.ssecurity), String(serviceToken)],
  }
}

/** Whether a MiNA answer means the service token is no longer accepted. */
function isAuthFailure(status, body) {
  if (status === 401 || status === 403) return true
  return typeof body === 'object' && body !== null
    && typeof body.message === 'string' && body.message.toLowerCase().includes('auth')
}

async function minaRequest(token, uri, { method = 'GET', form, signal } = {}) {
  const cookies = `userId=${token.userId}; serviceToken=${token.micoapi[1]}`
  const url = uri.includes('requestId=') || form !== undefined
    ? `${MINA_BASE}${uri}`
    : `${MINA_BASE}${uri}${uri.includes('?') ? '&' : '?'}requestId=app_ios_${randomId(30)}`
  const headers = { 'User-Agent': UA_MINA, Cookie: cookies }
  let body
  if (form !== undefined) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    const withId = { ...form, requestId: `app_ios_${randomId(30)}` }
    body = new URLSearchParams(withId).toString()
  }
  const response = await fetch(url, { method, headers, body, signal: timeoutSignal(REQUEST_TIMEOUT_MS, signal) })
  const text = await response.text()
  let parsed = null
  try {
    parsed = text === '' ? null : JSON.parse(text)
  } catch {
    parsed = null
  }
  return { status: response.status, body: parsed }
}

/**
 * List the account's MiNA speakers. Retries once through a token refresh when
 * the stored service token is refused but a passToken is stored.
 */
export async function deviceList(token, { refresh, signal } = {}) {
  const first = await minaRequest(token, '/admin/v2/device_list?master=0', { signal })
  if (first.status === 200 && first.body?.code === 0 && Array.isArray(first.body.data)) {
    return { devices: first.body.data, token }
  }
  if (!isAuthFailure(first.status, first.body) || token.passToken === undefined || refresh !== undefined) {
    throw new Error(`device_list failed (${first.status})`)
  }
  const refreshed = await minaTokenFromPassToken(token.userId, token.passToken, token.deviceId, { signal })
  const second = await minaRequest(refreshed, '/admin/v2/device_list?master=0', { signal })
  if (second.status === 200 && second.body?.code === 0 && Array.isArray(second.body.data)) {
    return { devices: second.body.data, token: refreshed }
  }
  throw new Error(`device_list failed after refresh (${second.status})`)
}

/**
 * Speak one text on one device. Same retry rule as `deviceList`.
 *
 * @returns {Promise<{ok: boolean, auth?: boolean, token: object}>} `ok`
 *   mirrors the ubus code; `auth` is true when the failure means the stored
 *   session can no longer renew itself and a fresh sign-in is needed.
 */
export async function speak(token, deviceId, text, { refresh, signal } = {}) {
  const message = JSON.stringify({ text })
  const send = (t) => minaRequest(t, '/remote/ubus', {
    method: 'POST',
    form: { deviceId, message, method: 'text_to_speech', path: 'mibrain' },
    signal,
  })
  const first = await send(token)
  if (first.status === 200 && first.body?.code === 0) return { ok: true, token }
  const firstWasAuth = isAuthFailure(first.status, first.body)
  if (!firstWasAuth || token.passToken === undefined || refresh !== undefined) {
    return { ok: false, auth: firstWasAuth, token }
  }
  let refreshed
  try {
    refreshed = await minaTokenFromPassToken(token.userId, token.passToken, token.deviceId, { signal })
  } catch {
    // The passToken itself was refused: only a fresh sign-in can recover.
    return { ok: false, auth: true, token }
  }
  const second = await send(refreshed)
  const ok = second.status === 200 && second.body?.code === 0
  return { ok, auth: !ok && isAuthFailure(second.status, second.body), token: refreshed }
}

// ---------------------------------------------------------------------------
// Persistence: one data directory, two small JSON files.
// ---------------------------------------------------------------------------

/** The default data directory: identifiable, outside every package install. */
export function defaultDataDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DSH-XiaoAi-Announcer')
  }
  return path.join(os.homedir(), '.local', 'share', 'dsh-xiaoai-announcer')
}

/** Read a JSON file, or null when it is absent or unreadable. */
export function readJsonFile(file) {
  try {
    // Synchronous read on purpose: two files of a few hundred bytes, read
    // once per announcement.
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Write a JSON file atomically: a temp file beside it, then a rename. */
export function writeJsonFile(file, value) {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`)
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

/** The stored token, or null. Shape: miservice's token dict. */
export function loadToken(dataDir) {
  return readJsonFile(path.join(dataDir, '.mi.token'))
}

export function saveToken(dataDir, token) {
  writeJsonFile(path.join(dataDir, '.mi.token'), token)
}

/** The stored speaker choice, or null. */
export function loadConfig(dataDir) {
  return readJsonFile(path.join(dataDir, 'config.json'))
}

export function saveConfig(dataDir, config) {
  writeJsonFile(path.join(dataDir, 'config.json'), config)
}

/** Whether setup is finished: a stored token and a chosen speaker. */
export function isReady(dataDir) {
  return existsSync(path.join(dataDir, '.mi.token')) && existsSync(path.join(dataDir, 'config.json'))
}

/**
 * Sign out: delete exactly the two stored files, nothing else.
 *
 * Deleting the local token does not revoke it; use the Xiaomi account's
 * signed-in devices page for that.
 */
export function signOut(dataDir) {
  const targets = [path.join(dataDir, '.mi.token'), path.join(dataDir, 'config.json')]
  for (const file of targets) {
    const resolved = path.resolve(file)
    if (!resolved.startsWith(`${path.resolve(dataDir)}${path.sep}`)) {
      throw new Error('refusing to delete outside the data directory')
    }
    if (existsSync(resolved)) unlinkSync(resolved)
  }
}
