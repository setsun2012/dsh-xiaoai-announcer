// Decision logic for the XiaoAi announcer.
//
// No DSH imports live here: the Host entry (index.js) injects the real
// delivery function, the tree inspector and the clock. That keeps every rule
// below testable without a running Harness or a speaker.

/** Turn end reasons that mean the task did not finish. */
export const FAILURE_REASONS = new Set(['error', 'aborted', 'blocked', 'max-tokens', 'interrupted'])
/** The tool whose call means the assistant is waiting for the user. */
export const QUESTION_TOOL = 'ask_user_question'
/** Reminders waiting for the one in-flight announcement. */
export const MAX_PENDING = 4
/** Upper bound for one delivery, covering one token refresh and a retry. */
export const DELIVER_TIMEOUT_MS = 70000
/** Same session and same kind within this window is a duplicate. */
export const REPEAT_GUARD_MS = 30000
/** Longest text one announcement may speak, in characters. */
export const MAX_PHRASE_CHARS = 80
/** Guard against a malformed parent chain. */
export const MAX_ANCESTRY_DEPTH = 16

/** The `reason.kind` of a `turn/end` event, or an empty string. */
export function reasonKind(event) {
  const reason = event?.data?.reason
  if (typeof reason === 'string') return reason
  if (reason && typeof reason.kind === 'string') return reason.kind
  return ''
}

/**
 * Walk a child id up its recorded parents to the top session it belongs to.
 * Stops at a missing parent, a cycle or the depth guard.
 */
export function topAncestor(id, parentOf) {
  let current = String(id)
  const seen = new Set([current])
  for (let depth = 0; depth < MAX_ANCESTRY_DEPTH; depth += 1) {
    const parent = parentOf.get(current)
    if (parent === undefined) return current
    const next = String(parent)
    if (seen.has(next)) return current
    seen.add(next)
    current = next
  }
  return current
}

/** In-flight subagent runs (start without end) whose tree root is `mainId`. */
export function countActiveRuns(mainId, activeRuns, parentOf) {
  let count = 0
  for (const run of activeRuns.values()) {
    if (topAncestor(run.id, parentOf) === mainId) count += 1
  }
  return count
}

/**
 * One announcement at a time, through one injected delivery call, with a
 * duplicate guard. `deliver(kind, text)` must answer `{ok: boolean}` and may
 * not throw; a slow delivery is cut off at `DELIVER_TIMEOUT_MS`.
 */
export function createAnnouncer({
  deliver, inspect, logger,
  ready = () => true, beforeSpeak = () => true, phraseFor = () => undefined,
  now = Date.now, deliverTimeoutMs = DELIVER_TIMEOUT_MS,
}) {
  const knownSubagents = new Set()
  const parentOf = new Map()
  const activeRuns = new Map()
  const deferred = new Set()
  const generation = new Map()
  const lastSpoken = new Map()
  const queue = []
  let disposed = false
  let running = false
  let announcedNotReady = false
  let announcedReady = false

  const bump = (id) => {
    const next = (generation.get(id) ?? 0) + 1
    generation.set(id, next)
    return next
  }

  const pump = () => {
    if (disposed || running || queue.length === 0) return
    const job = queue.shift()
    running = true

    let settled = false
    const finish = (outcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      running = false
      if (outcome === 'ok') {
        logger.info(`[DSH-XiaoAi-Announcer] local speaker announcement accepted (${job.kind})`)
      } else {
        // Allow a later event of the same kind to retry.
        lastSpoken.delete(`${job.sessionId}:${job.kind}`)
        logger.warn(`[DSH-XiaoAi-Announcer] delivery ${outcome} (${job.kind})`)
      }
      job.settle?.(outcome === 'ok' ? { ok: true } : { ok: false, error: outcome })
      pump()
    }

    const timer = setTimeout(() => finish('timeout'), deliverTimeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    Promise.resolve()
      .then(() => deliver(job.kind, job.text))
      .then((result) => finish(result?.ok === true ? 'ok' : `rejected: ${result?.error ?? 'unknown'}`))
      .catch((error) => finish(`error: ${String(error?.message ?? error)}`))
  }

  const speak = (sessionId, kind) => {
    if (disposed) return
    if (!ready()) {
      // Setup (local Xiaomi login and speaker choice) is not finished: stay
      // silent instead of a delivery that can only fail.
      if (!announcedNotReady) {
        announcedNotReady = true
        logger.info('[DSH-XiaoAi-Announcer] setup is not complete; reminders stay silent until the local speaker login finishes')
      }
      return
    }
    if (!announcedReady) {
      announcedReady = true
      logger.info('[DSH-XiaoAi-Announcer] setup detected; reminders are active')
    }
    // The per-event policy (master switch, chosen kinds, quiet hours) is applied
    // at announcement time, so a settings change takes effect immediately.
    if (!beforeSpeak(kind, new Date(now()))) return
    const key = `${sessionId}:${kind}`
    const last = lastSpoken.get(key)
    if (last !== undefined && now() - last < REPEAT_GUARD_MS) return
    if (queue.length >= MAX_PENDING) {
      logger.warn('[DSH-XiaoAi-Announcer] reminder queue full; event dropped')
      return
    }
    lastSpoken.set(key, now())
    // The text is resolved at queue time so a later settings change cannot
    // alter an announcement that is already on its way.
    const text = phraseFor(kind)
    queue.push({ sessionId, kind, text: typeof text === 'string' ? text : '' })
    pump()
  }

  const look = async (id) => {
    try {
      return await inspect(id)
    } catch (error) {
      logger.warn(`[DSH-XiaoAi-Announcer] subagent inspection failed: ${String(error?.message ?? error)}`)
      return { running: 0, parentRunning: undefined }
    }
  }

  /** A main turn ended normally: speak only when nothing of its tree still runs. */
  const complete = async (id, claimed) => {
    const { running: live } = await look(id)
    if (disposed || generation.get(id) !== claimed) return
    if (live > 0) {
      deferred.add(id)
      return
    }
    deferred.delete(id)
    speak(id, 'completed')
  }

  /**
   * A watched tree lost a member. The parent is usually woken into a new turn
   * before `subagent/end` is published, and that turn's end is authoritative;
   * only a parent that stays idle gets the neutral phrase.
   */
  const settle = async (id) => {
    if (!deferred.has(id)) return
    const claimed = bump(id)
    const { running: live, parentRunning } = await look(id)
    if (disposed || generation.get(id) !== claimed || !deferred.has(id)) return
    if (live > 0 || parentRunning === true) return
    deferred.delete(id)
    speak(id, 'subtasks-finished')
  }

  const settleAll = () => {
    for (const id of [...deferred]) void settle(id).catch(() => {})
  }

  const isSubagent = (session, id) => session?.header?.origin === 'subagent' || knownSubagents.has(id)

  const onSessionEvent = (session, event) => {
    const id = String(session?.id ?? '')
    if (id === '') return
    const parent = session?.header?.parentSession
    if (isSubagent(session, id)) {
      if (parent !== undefined) parentOf.set(id, String(parent))
      return
    }

    const type = event?.type
    if (type === 'approval/asked') {
      speak(id, 'approval')
      return
    }
    if (type === 'tool/call') {
      // Only the tool name is read; its arguments may contain user content.
      if (event?.data?.name === QUESTION_TOOL) speak(id, 'question')
      return
    }
    if (type !== 'turn/end') return

    const reason = reasonKind(event)
    if (reason === 'completed') {
      void complete(id, bump(id)).catch(() => {})
      return
    }
    if (FAILURE_REASONS.has(reason)) {
      bump(id)
      deferred.delete(id)
      speak(id, 'failed')
      return
    }
    // `forked`, a missing reason or a kind added by another plugin is not a
    // task result, so nothing is spoken for it.
  }

  const onSubagentStart = (info) => {
    const child = String(info?.id ?? '')
    const parent = String(info?.parentSessionId ?? '')
    if (child === '') return
    knownSubagents.add(child)
    if (parent !== '') parentOf.set(child, parent)
    if (info?.runId !== undefined) activeRuns.set(String(info.runId), { id: child })
  }

  const onSubagentEnd = (info) => {
    if (info?.runId !== undefined) activeRuns.delete(String(info.runId))
    settleAll()
  }

  const onAgentDisposed = () => {
    settleAll()
  }

  const onSessionDisposed = (session) => {
    const id = String(session?.id ?? '')
    if (id === '') return
    bump(id)
    deferred.delete(id)
    activeRuns.forEach((run, runId) => {
      if (run.id === id) activeRuns.delete(runId)
    })
  }

  /**
   * Speak one text right away, for the settings page's test button.
   *
   * Bypasses the event rules and the duplicate guard on purpose: the user asked
   * to hear this text. Shares the queue and the one-helper-at-a-time rule with
   * event announcements, and applies the same length cap.
   *
   * @returns {Promise<{ok: boolean, error?: string}>} the helper's outcome.
   */
  const speakNow = (text) => new Promise((resolve) => {
    if (disposed) {
      resolve({ ok: false, error: 'plugin is unloading' })
      return
    }
    if (!ready()) {
      resolve({ ok: false, error: 'setup is not complete' })
      return
    }
    const trimmed = String(text ?? '').trim().slice(0, MAX_PHRASE_CHARS)
    if (trimmed === '') {
      resolve({ ok: false, error: 'text is empty' })
      return
    }
    if (queue.length >= MAX_PENDING) {
      resolve({ ok: false, error: 'announcement queue is full' })
      return
    }
    queue.push({
      sessionId: 'settings-test', kind: 'test',
      text: trimmed, settle: resolve,
    })
    pump()
  })

  const dispose = () => {
    disposed = true
    // A queued test must answer its caller instead of leaving the page waiting.
    for (const job of queue) job.settle?.({ ok: false, error: 'plugin is unloading' })
    queue.length = 0
    deferred.clear()
    activeRuns.clear()
  }

  return {
    onSessionEvent, onSubagentStart, onSubagentEnd, onAgentDisposed, onSessionDisposed, speakNow, dispose,
    countActiveRuns: id => countActiveRuns(id, activeRuns, parentOf),
  }
}
