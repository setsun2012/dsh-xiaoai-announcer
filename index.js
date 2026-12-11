// Host entry for the XiaoAi announcer bundle.
//
// The decision rules live in lib/decide.js, the Xiaomi wire client in
// lib/xiaomi.js; this file only wires them to what the running Harness
// offers: the plugin Config, the session/subagent events, the live agent
// registry, the web server and the data directory. The Config is the single
// source of truth for the settings page and for what may be spoken.
import path from 'node:path'

import z from '@deepseek-ai/schemastery'

import { createAnnouncer } from './lib/decide.js'
import { noteAuthExhausted, noteAuthRecovered, registerLoginRoutes } from './lib/login-route.js'
import { registerRoutes as registerTestRoutes } from './lib/test-route.js'
import * as xiaomi from './lib/xiaomi.js'

const MAX_PHRASE_LENGTH = 80

/** Spoken when the matching typed field is empty. */
export const DEFAULT_PHRASES = {
  completed: 'DeepSeek 任务已完成。',
  'subtasks-finished': 'DeepSeek 后台子任务已全部结束，请回到电脑查看结果。',
  approval: 'DeepSeek 有操作需要你审批，请回到电脑处理。',
  question: 'DeepSeek 有问题需要你回答，请回到电脑处理。',
  failed: 'DeepSeek 任务未能正常完成，请回到电脑查看。',
}

const phrase = (fallback) => z.string().max(MAX_PHRASE_LENGTH).default(fallback).volatile()

/** Settings edited in DSH Settings > XiaoAi announcer; all volatile. */
export const Config = z.object({
  /** Master switch. Off pauses every announcement without uninstalling. */
  enabled: z.boolean().default(true).volatile(),
  /** Kinds of events that are announced. */
  events: z.array(z.union([
    z.const('completed'),
    z.const('subtasks-finished'),
    z.const('approval'),
    z.const('question'),
    z.const('failed'),
  ])).default(['completed', 'approval', 'question', 'failed']).volatile(),
  phraseCompleted: phrase(DEFAULT_PHRASES.completed),
  phraseSubtasksFinished: phrase(DEFAULT_PHRASES['subtasks-finished']),
  phraseApproval: phrase(DEFAULT_PHRASES.approval),
  phraseQuestion: phrase(DEFAULT_PHRASES.question),
  phraseFailed: phrase(DEFAULT_PHRASES.failed),
  /** Failures are announced only while this is on. */
  speakFailures: z.boolean().default(true).volatile(),
  /** Silence every announcement inside a daily window. */
  quietHours: z.boolean().default(false).volatile(),
  quietFrom: z.string().default('23:00').volatile(),
  quietTo: z.string().default('07:00').volatile(),
  /**
   * Where the Xiaomi session token and the speaker choice are stored. The
   * default is one identifiable directory outside every package install; a
   * user who wants it elsewhere can point it anywhere.
   */
  dataDir: z.string().default(xiaomi.defaultDataDir()).volatile(),
})

/** Live agents of a session's descendant tree, and whether that session runs. */
async function inspectTree(ctx, id) {
  const agents = ctx.get('agents', false)
  if (agents === undefined) return { running: 0, parentRunning: undefined }
  const subagents = ctx.get('subagents', false)

  let ids = []
  let listed = false
  if (subagents !== undefined) {
    try {
      ids = (await subagents.listDescendants(id))
        // Diagnostic rows mark a child whose record could not be read.
        .filter((row) => row.kind === undefined || row.kind === 'child')
        .map((row) => row.id)
        .filter((child) => typeof child === 'string' && child !== id)
      listed = true
    } catch {
      // Listing unavailable: fall back to the direct-child scan below.
    }
  }
  if (!listed) {
    ids = agents
      .list()
      .filter((candidate) => candidate.id !== id && String(candidate.session?.header?.parentSession ?? '') === id)
      .map((candidate) => candidate.id)
  }

  let running = 0
  for (const child of ids) {
    if (agents.get(child)?.status === 'running') running += 1
  }
  const parent = agents.get(id)
  return { running, parentRunning: parent === undefined ? undefined : parent.status === 'running' }
}

const PHRASE_FIELDS = {
  completed: 'phraseCompleted',
  'subtasks-finished': 'phraseSubtasksFinished',
  approval: 'phraseApproval',
  question: 'phraseQuestion',
  failed: 'phraseFailed',
}

/** Minutes since midnight for an HH:MM clock string; NaN when malformed. */
function minutesOf(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())
  if (!match) return Number.NaN
  const minutes = Number(match[1]) * 60 + Number(match[2])
  return Number.isFinite(minutes) && minutes >= 0 && minutes < 1440 ? minutes : Number.NaN
}

export function apply(ctx, config) {
  const dataDir = () => path.resolve(String(config.dataDir.get() || xiaomi.defaultDataDir()))

  /** The configured wording for one kind, or the built-in default. */
  const phraseFor = (kind) => {
    const field = PHRASE_FIELDS[kind]
    if (field === undefined) return DEFAULT_PHRASES[kind]
    const text = config[field].get()
    return typeof text === 'string' && text.trim() !== '' ? text.trim() : DEFAULT_PHRASES[kind]
  }

  /**
   * One announcement: read the stored session, speak on the chosen speaker,
   * keep a refreshed session when Xiaomi issued one. Never throws.
   */
  const deliver = async (kind, text) => {
    const token = xiaomi.loadToken(dataDir())
    const speaker = xiaomi.loadConfig(dataDir())
    if (token === null || speaker === null) return { ok: false, error: 'setup is not complete' }
    const spoken = typeof text === 'string' && text.trim() !== '' ? text.trim() : phraseFor(kind)
    try {
      const result = await xiaomi.speak(token, speaker.device_id, spoken.slice(0, 80))
      if (result.token !== token) xiaomi.saveToken(dataDir(), result.token)
      // A session that can no longer renew itself is surfaced on the settings
      // page; a successful speak clears the notice.
      if (result.ok) noteAuthRecovered()
      else if (result.auth === true) noteAuthExhausted()
      return { ok: result.ok, error: result.ok ? undefined : 'speaker refused' }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  const announcer = createAnnouncer({
    deliver,
    inspect: (id) => inspectTree(ctx, id),
    logger: ctx.logger,
    // Checked per event, so reminders start as soon as setup finishes.
    ready: () => xiaomi.isReady(dataDir()),
    // Reads the live Config reference; `.volatile()` fields update in place,
    // so a settings change applies to the next event without a reload.
    beforeSpeak: (kind, now = new Date()) => {
      if (!config.enabled.get()) return false
      if (kind === 'failed' && !config.speakFailures.get()) return false
      if (!config.events.get().includes(kind)) return false
      if (!config.quietHours.get()) return true
      const from = minutesOf(config.quietFrom.get())
      const to = minutesOf(config.quietTo.get())
      if (Number.isNaN(from) || Number.isNaN(to) || from === to) return true
      const nowMinutes = now.getHours() * 60 + now.getMinutes()
      const quiet = from < to
        ? nowMinutes >= from && nowMinutes < to
        : nowMinutes >= from || nowMinutes < to
      return !quiet
    },
    phraseFor,
  })

  const disposers = [
    ctx.on('session/event', announcer.onSessionEvent, { global: true }),
    ctx.on('subagent/start', announcer.onSubagentStart, { global: true }),
    ctx.on('subagent/end', announcer.onSubagentEnd, { global: true }),
    ctx.on('agent/disposed', announcer.onAgentDisposed, { global: true }),
    ctx.on('session/disposed', announcer.onSessionDisposed, { global: true }),
  ]

  // The settings page reaches the speaker and the guided sign-in through these
  // routes. They are optional: without a web server the plugin keeps
  // announcing events and the page reports the actions unavailable.
  ctx.inject(['webServer'], (serverCtx) => {
    serverCtx.effect(() => {
      // An empty test text means "play what this kind would say now": the
      // saved wording or, when none is saved, the default.
      const test = registerTestRoutes(serverCtx.webServer, (kind, text) =>
        announcer.speakNow(String(text ?? '').trim() !== '' ? text : phraseFor(kind)))
      const login = registerLoginRoutes(serverCtx.webServer, xiaomi, dataDir())
      return () => {
        test()
        login()
      }
    }, 'xiaoai-announcer: routes')
  })

  return () => {
    for (const dispose of disposers) {
      try { dispose() } catch {}
    }
    announcer.dispose()
  }
}
