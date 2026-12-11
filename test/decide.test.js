// Offline rules for the announcer. No DSH, no speaker, no network: the
// delivery is an in-memory fake that records what would be spoken.
import assert from 'node:assert/strict'
import test from 'node:test'

import { createAnnouncer, countActiveRuns, reasonKind, topAncestor } from '../lib/decide.js'

const silent = { info() {}, warn() {} }

/**
 * A harness with a recording delivery. `deliverResult(kind, text, index)`
 * may override the outcome of each call; the default answers ok.
 */
function harness({ inspect, ready, beforeSpeak, phraseFor, deliverResult } = {}) {
  const delivered = []
  const announcer = createAnnouncer({
    deliver: async (kind, text) => {
      delivered.push({ kind, text })
      if (typeof deliverResult === 'function') return deliverResult(kind, text, delivered.length)
      return { ok: true }
    },
    inspect: inspect ?? (async () => ({ running: 0, parentRunning: false })),
    logger: silent,
    ready: ready ?? (() => true),
    beforeSpeak: beforeSpeak ?? (() => true),
    phraseFor: phraseFor ?? (() => undefined),
    now: () => 1_000_000,
    deliverTimeoutMs: 5_000,
  })
  return { announcer, delivered }
}

const main = (id = 'main-1') => ({ id, header: { origin: undefined } })
const child = (id, parentSession) => ({ id, header: { origin: 'subagent', parentSession } })
const turnEnd = (kind, extra = {}) => ({ type: 'turn/end', data: { turn: 1, reason: { kind, ...extra } } })
const flush = () => new Promise((resolve) => setImmediate(resolve))
const flushAll = async (times = 4) => { for (let i = 0; i < times; i += 1) await flush() }

test('reasonKind reads the object form and tolerates anything else', () => {
  assert.equal(reasonKind(turnEnd('completed')), 'completed')
  assert.equal(reasonKind({ type: 'turn/end', data: { reason: 'error' } }), 'error')
  assert.equal(reasonKind({ type: 'turn/end' }), '')
  assert.equal(reasonKind(undefined), '')
})

test('topAncestor follows parents, stops at cycles and at the depth guard', () => {
  const parents = new Map([['c', 'b'], ['b', 'a'], ['x', 'x']])
  assert.equal(topAncestor('c', parents), 'a')
  assert.equal(topAncestor('x', parents), 'x')
  const loop = new Map([['n1', 'n2'], ['n2', 'n1']])
  assert.equal(topAncestor('n1', loop), 'n2')
})

test('countActiveRuns only counts runs of the same tree', () => {
  const parents = new Map([['c1', 'main-1'], ['c2', 'other']])
  const runs = new Map([['r1', { id: 'c1' }], ['r2', { id: 'c2' }], ['r3', { id: 'main-1' }]])
  assert.equal(countActiveRuns('main-1', runs, parents), 2)
  assert.equal(countActiveRuns('other', runs, parents), 1)
})

test('a completed main turn announces exactly once', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].kind, 'completed')
})

test('the configured phrase is what gets delivered', async () => {
  const { announcer, delivered } = harness({ phraseFor: (kind) => `custom:${kind}` })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered[0].text, 'custom:completed')
})

test('failure reasons announce the failed kind', async () => {
  for (const reason of ['error', 'aborted', 'blocked', 'max-tokens', 'interrupted']) {
    const { announcer, delivered } = harness()
    announcer.onSessionEvent(main(), turnEnd(reason, { error: { message: 'secret' } }))
    await flushAll()
    assert.equal(delivered.length, 1, reason)
    assert.equal(delivered[0].kind, 'failed', reason)
  }
})

test('approvals and ask-user questions announce; other tools stay silent', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  announcer.onSessionEvent(main(), { type: 'tool/call', data: { name: 'ask_user_question' } })
  announcer.onSessionEvent(main(), { type: 'tool/call', data: { name: 'web_search' } })
  await flushAll()
  assert.deepEqual(delivered.map((d) => d.kind), ['approval', 'question'])
})

test('a subagent session never announces for itself', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(child('c1', 'main-1'), turnEnd('completed'))
  announcer.onSessionEvent(child('c2', 'main-1'), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 0)
})

test('forked and unknown reasons stay silent', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(main(), turnEnd('forked'))
  announcer.onSessionEvent(main(), turnEnd(''))
  await flushAll()
  assert.equal(delivered.length, 0)
})

test('a completed turn with live children defers to the tree settling', async () => {
  const state = { running: 1, parentRunning: false }
  const { announcer, delivered } = harness({ inspect: async () => ({ ...state }) })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered.length, 0)
  state.running = 0
  announcer.onSubagentEnd({ runId: 'r1', id: 'c1', parentSessionId: 'main-1', local: true })
  await flushAll()
  assert.deepEqual(delivered.map((d) => d.kind), ['subtasks-finished'])
})

test('a parent woken into a new turn is not double-announced', async () => {
  const state = { running: 1, parentRunning: false }
  const { announcer, delivered } = harness({ inspect: async () => ({ ...state }) })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered.length, 0)
  // The children end, but the parent has been woken into a new turn: that
  // turn's end is the only announcement that may follow.
  state.running = 0
  state.parentRunning = true
  announcer.onSubagentEnd({ runId: 'r1', id: 'c1', parentSessionId: 'main-1', local: true })
  await flushAll()
  assert.equal(delivered.length, 0)
  state.parentRunning = false
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.deepEqual(delivered.map((d) => d.kind), ['completed'])
})

test('a failed turn cancels a deferred completion', async () => {
  const state = { running: 1, parentRunning: false }
  const { announcer, delivered } = harness({ inspect: async () => ({ ...state }) })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  announcer.onSessionEvent(main(), turnEnd('error'))
  await flushAll()
  state.running = 0
  announcer.onSubagentEnd({ runId: 'r1', id: 'c1', parentSessionId: 'main-1', local: true })
  await flushAll()
  assert.deepEqual(delivered.map((d) => d.kind), ['failed'])
})

test('the same kind in one session inside the guard window is a duplicate', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'b', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 1)
})

test('a failed delivery allows a retry of the same kind', async () => {
  let fail = true
  const { announcer, delivered } = harness({ deliverResult: () => (fail ? { ok: false, error: 'refused' } : { ok: true }) })
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 1)
  fail = false
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'b', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 2)
})

test('the per-event policy can mute a kind, the master switch and quiet hours', async () => {
  const policy = { enabled: true, quiet: false, kinds: new Set(['completed', 'approval']) }
  const { announcer, delivered } = harness({
    beforeSpeak: (kind) => {
      if (!policy.enabled) return false
      if (policy.quiet) return false
      return policy.kinds.has(kind)
    },
  })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered.length, 1)

  announcer.onSessionEvent(main('m-2'), turnEnd('error', { error: { message: 'secret' } }))
  await flushAll()
  assert.equal(delivered.length, 1, 'a muted kind stays silent')

  policy.enabled = false
  announcer.onSessionEvent(main('m-3'), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 1, 'the master switch is read at announcement time')

  policy.enabled = true
  policy.quiet = true
  announcer.onSessionEvent(main('m-4'), { type: 'approval/asked', data: { id: 'b', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 1, 'quiet hours are read at announcement time')
})

test('a muted completion does not wake a deferred subtasks-finished announcement', async () => {
  const state = { running: 1, parentRunning: false }
  const { announcer, delivered } = harness({
    inspect: async () => ({ ...state }),
    beforeSpeak: (kind) => kind !== 'subtasks-finished',
  })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  state.running = 0
  announcer.onSubagentEnd({ runId: 'r1', id: 'c1', parentSessionId: 'main-1', local: true })
  await flushAll()
  assert.equal(delivered.length, 0)
})

test('an unfinished setup stays silent', async () => {
  const { announcer, delivered } = harness({ ready: () => false })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  announcer.onSessionEvent(main(), { type: 'approval/asked', data: { id: 'a', toolName: 'pwsh' } })
  await flushAll()
  assert.equal(delivered.length, 0)
})

test('speakNow plays the given text and reports the outcome', async () => {
  const { announcer, delivered } = harness()
  const outcome = announcer.speakNow('新文案试听')
  await flushAll()
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].kind, 'test')
  assert.equal(delivered[0].text, '新文案试听')
  assert.deepEqual(await outcome, { ok: true })
})

test('speakNow reports a failure and refuses empty or over-long text', async () => {
  const { announcer, delivered } = harness({ deliverResult: () => ({ ok: false, error: 'refused' }) })
  const outcome = announcer.speakNow('x')
  await flushAll()
  assert.equal((await outcome).ok, false)

  assert.equal((await announcer.speakNow('   ')).error, 'text is empty')
  const long = announcer.speakNow('y'.repeat(200))
  await flushAll()
  assert.equal(delivered[delivered.length - 1].text.length, 80, 'over-long text is cut to the cap')
  assert.equal((await long).ok, false, 'the refused delivery reports its failure')
})

test('a queued test is answered when the plugin unloads', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { announcer } = harness({ deliverResult: async () => { await gate; return { ok: true } } })
  void announcer.speakNow('first')
  await flush()
  const second = announcer.speakNow('second')
  announcer.dispose()
  assert.equal((await second).ok, false)
  release()
})

test('a delivery that never settles is cut off by its timeout', async () => {
  const { announcer, delivered } = harness({
    deliverResult: () => new Promise(() => {}),
    // The harness default of 5 s is still long for a unit test; use a short one.
  })
  const short = createAnnouncer({
    deliver: () => new Promise(() => {}),
    inspect: async () => ({ running: 0, parentRunning: false }),
    logger: silent,
    now: () => 1_000_000,
    deliverTimeoutMs: 20,
  })
  const outcome = short.speakNow('slow')
  assert.equal((await outcome).ok, false)
  assert.match((await outcome).error, /timeout/)
  announcer.dispose()
  assert.equal(delivered.length, 0)
})

test('dispose stops pending work', async () => {
  const { announcer, delivered } = harness()
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  announcer.dispose()
  announcer.onSessionEvent(main('later'), turnEnd('completed'))
  await flushAll()
  assert.equal(delivered.length, 1)
})

test('a disposed session cancels its deferred completion', async () => {
  const state = { running: 1, parentRunning: false }
  const { announcer, delivered } = harness({ inspect: async () => ({ ...state }) })
  announcer.onSessionEvent(main(), turnEnd('completed'))
  await flushAll()
  announcer.onSessionDisposed(main())
  state.running = 0
  announcer.onSubagentEnd({ runId: 'r1', id: 'c1', parentSessionId: 'main-1', local: true })
  await flushAll()
  assert.equal(delivered.length, 0)
})
