// Settings page for the XiaoAi announcer.
//
// Registered into the host's `settings.section` slot. Values are read and
// written through the Host settings form of this plugin's profile entry, so
// the page and the speaking plugin share one persisted Config and a change
// applies to the next event without a reload.
window.__ModuleLoader__.load({
  id: 'dsh-xiaoai-announcer',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    /** Profile entry id of the speaking plugin; also its settings namespace. */
    const ENTRY_ID = 'dsh-xiaoai-announcer'
    const NS = 'settings.xiaoaiAnnouncer'
    const STYLE_ID = 'dsh-xiaoai-announcer-style'
    /** Same route prefix the host routes are registered under. */
    const BASE_PATH = '/dsh-xiaoai-announcer'

    const KINDS = [
      { id: 'completed', field: 'phraseCompleted' },
      { id: 'subtasks-finished', field: 'phraseSubtasksFinished' },
      { id: 'approval', field: 'phraseApproval' },
      { id: 'question', field: 'phraseQuestion' },
      { id: 'failed', field: 'phraseFailed' },
    ]

    const en = {
      nav: 'XiaoAi announcer',
      title: 'XiaoAi speaker announcements',
      intro: 'Speaks a short phrase on the chosen Xiaomi speaker when a task finishes, needs approval or an answer, or fails.',
      enabled: 'Enable announcements',
      enabledHint: 'Off pauses every announcement; nothing is uninstalled.',
      notReady: 'Setup is not finished: sign in and pick a speaker with SETUP-LOGIN.cmd in the component folder first.',
      events: 'Events to announce',
      eventsHint: 'Each enabled event speaks its own phrase.',
      kindCompleted: 'Task completed',
      kindSubtasks: 'Background subtasks finished',
      kindApproval: 'Approval needed',
      kindQuestion: 'Question needs an answer',
      kindFailed: 'Task failed',
      phrases: 'Spoken text',
      phrasesHint: 'Up to 80 characters each. Leave empty to use the default text.',
      quiet: 'Do not disturb',
      quietHint: 'No announcements inside this daily time window.',
      quietFrom: 'From',
      quietTo: 'To',
      badClock: 'Use HH:MM, for example 23:00.',
      speakFailures: 'Also announce failures',
      speakFailuresHint: 'Off keeps the speaker silent for failed or interrupted tasks.',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Could not save. Reopen the page and try again.',
      unavailable: 'Settings are unavailable in this window.',
      reset: 'Restore default texts',
      test: 'Play',
      testing: 'Playing…',
      testOk: 'Played. Check that the speaker said the new text.',
      testFailed: 'Could not play',
      testEmpty: 'Type some text first.',
      testTooLong: 'The text is longer than 80 characters.',
      connection: 'Speaker connection',
      connected: 'Connected: {name} ({hardware})',
      notConnected: 'Not set up yet. Sign in with the QR code and pick a speaker; announcements stay silent until then.',
      needsRelogin: 'The stored sign-in has expired. Sign in with the QR code again to keep announcements working.',
      signOut: 'Sign out',
      signOutConfirm: 'Delete the stored Xiaomi session and speaker choice? The speaker stays silent until you sign in again. (This does not revoke the session on Xiaomi\'s side.)',
      signedOut: 'Signed out.',
      scan: 'Sign in with QR code',
      scanAgain: 'Sign in again (new QR code)',
      scanWaiting: 'Scan the code with the Mi Home or Xiaomi account app on your phone…',
      scanExpired: 'The code expired. Generate a new one.',
      scanFailed: 'Sign-in failed: {error}',
      pickSpeaker: 'Pick the announcement speaker',
      save: 'Save speaker',
      saved: 'Saved. {name} will now speak the announcements.',
      browserLink: 'Or open this link on a signed-in device',
    }

    const zh = {
      nav: '小爱播报',
      title: '小爱音箱播报',
      intro: '任务完成、等待审批、等待回答或执行失败时，让选定的 Xiaomi 音箱播报一句短语。',
      enabled: '启用播报',
      enabledHint: '关闭后暂停所有播报，不卸载任何内容。',
      notReady: '尚未完成初始化：请先在组件目录运行 SETUP-LOGIN.cmd 登录并选择音箱。',
      events: '播报的事件',
      eventsHint: '每类事件使用各自的文案。',
      kindCompleted: '任务完成',
      kindSubtasks: '后台子任务全部结束',
      kindApproval: '需要审批',
      kindQuestion: '需要回答',
      kindFailed: '任务失败',
      phrases: '播报文案',
      phrasesHint: '每句最多 80 个字符；留空则使用默认文案。',
      quiet: '免打扰时段',
      quietHint: '在每天的这段时间内不播报。',
      quietFrom: '开始',
      quietTo: '结束',
      badClock: '请使用 HH:MM 格式，例如 23:00。',
      speakFailures: '失败时也播报',
      speakFailuresHint: '关闭后，任务失败或中断时音箱保持安静。',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败，请重新打开页面后再试。',
      unavailable: '此窗口无法使用设置。',
      reset: '恢复默认文案',
      test: '试听',
      testing: '播放中…',
      testOk: '已播放，请确认音箱说的是新文字。',
      testFailed: '播放失败',
      testEmpty: '请先输入要播放的文字。',
      testTooLong: '文字超过 80 个字符。',
      connection: '音箱连接',
      connected: '已连接：{name}（{hardware}）',
      notConnected: '尚未初始化。扫码登录并选择音箱后才会开始播报；在那之前保持安静。',
      needsRelogin: '已存的登录已失效。请重新扫码，播报才能继续工作。',
      signOut: '退出登录',
      signOutConfirm: '删除已存的小米会话与音箱选择？退出后音箱将保持安静，直到重新登录。（本地删除不会吊销小米那边的会话。）',
      signedOut: '已退出。',
      scan: '扫码登录',
      scanAgain: '重新扫码（生成新二维码）',
      scanWaiting: '请用手机上的米家或小米账号 App 扫码……',
      scanExpired: '二维码已过期，请重新生成。',
      scanFailed: '登录失败：{error}',
      pickSpeaker: '选择播报音箱',
      save: '保存音箱',
      saved: '已保存。「{name}」将负责播报。',
      browserLink: '或在已登录的设备上打开此链接',
    }

    // Class names are prefixed `xa-` and use only host theme tokens, so the
    // page follows light/dark themes and never collides with another plugin.
    const STYLE = `
      .xa-root { padding: 4px 0 16px; color: var(--dsw-alias-label-primary); font-size: 14px; }
      .xa-intro { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; margin: 0 0 8px; }
      .xa-heading { font-size: 14px; font-weight: 600; margin: 18px 0 4px; }
      .xa-row { display: flex; align-items: center; justify-content: space-between; gap: 48px; padding: 10px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
      .xa-rowStack { display: block; }
      .xa-rowText { display: flex; flex-direction: column; gap: 4px; flex: 1 1 0; min-width: 0; }
      .xa-title { font-size: 14px; line-height: 22px; }
      .xa-desc { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
      .xa-control { display: flex; align-items: center; gap: 8px; flex: none; }
      .xa-note { color: var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-tertiary)); font-size: 12px; line-height: 18px; padding: 8px 0; }
      .xa-checks { display: flex; flex-wrap: wrap; gap: 8px 20px; padding-top: 6px; }
      .xa-check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; }
      .xa-check input { accent-color: var(--dsw-alias-brand-primary); width: 14px; height: 14px; }
      .xa-input { box-sizing: border-box; height: 36px; width: 320px; max-width: 100%; padding: 0 12px; background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); border: none; border-radius: var(--dsw-radius-md); font: inherit; font-size: 14px; outline: none; }
      .xa-input-short { width: 96px; }
      .xa-input:focus { outline: var(--dsw-focus-ring-width, 1px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
      .xa-input:disabled { opacity: .5; }
      .xa-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; font-size: 13px; }
      .xa-switchControl { border: 0; background: none; padding: 0; cursor: pointer; display: inline-flex; }
      .xa-switchControl[disabled] { cursor: not-allowed; opacity: .45; }
      .xa-switchControl:focus-visible { outline: var(--dsw-focus-ring-width, 1px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; border-radius: var(--dsw-radius-sm); }
      .xa-track { display: inline-block; position: relative; width: 24px; height: 14px; border-radius: 7px; background: var(--dsw-alias-border-l2); }
      .xa-track[data-on="true"] { background: var(--dsw-alias-state-business-primary); }
      .xa-thumb { position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: var(--dsw-alias-bg-layer-1); transition: transform .12s var(--ds-ease-in-out); }
      .xa-track[data-on="true"] .xa-thumb { transform: translate(10px); }
      .xa-actions { display: flex; align-items: center; gap: 10px; padding-top: 12px; }
      .xa-button { height: 32px; padding: 0 12px; border: none; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer; }
      .xa-button:hover:not([disabled]) { background: var(--dsw-alias-interactive-bg-hover-solid); }
      .xa-button:disabled { opacity: .5; cursor: not-allowed; }
      .xa-phrase { display: flex; align-items: center; gap: 8px; width: 100%; }
      .xa-phrase .xa-input { flex: 1 1 auto; width: auto; min-width: 0; }
      .xa-test { height: 32px; padding: 0 12px; border: none; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer; flex: none; }
      .xa-test:hover:not([disabled]) { background: var(--dsw-alias-interactive-bg-hover-solid); }
      .xa-test:disabled { opacity: .5; cursor: not-allowed; }
      .xa-testResult { font-size: 12px; line-height: 18px; padding-top: 6px; color: var(--dsw-alias-label-tertiary); }
      .xa-testResultError { color: var(--dsw-alias-state-error-primary); }
      .xa-status { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .xa-statusError { color: var(--dsw-alias-state-error-primary); }
    `

    /** Mount the page's stylesheet once; it uses only host theme tokens. */
    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = STYLE
      document.head.appendChild(style)
    }

    /** Read one settings form and follow its changes. */
    function useFormState(ctx) {
      const scope = useMemo(() => {
        try {
          return ctx.configForms.get(ENTRY_ID)
        } catch {
          return undefined
        }
      }, [ctx])
      const [snapshot, setSnapshot] = useState(() => scope?.getSnapshot?.() ?? null)
      useEffect(() => {
        if (scope === undefined) {
          setSnapshot({ status: 'unavailable', value: {}, revision: 0, writable: false })
          return undefined
        }
        const update = () => setSnapshot(scope.getSnapshot())
        update()
        return scope.subscribe(update)
      }, [scope])
      return [snapshot, scope]
    }

    function Row(props) {
      return h('div', { className: props.stack === true ? 'xa-row xa-rowStack' : 'xa-row' },
        h('div', { className: 'xa-rowText' },
          h('div', { className: 'xa-title' }, props.label),
          props.hint ? h('div', { className: 'xa-desc' }, props.hint) : null),
        props.stack === true
          ? h('div', { className: 'xa-control', style: { marginTop: '8px' } }, props.children)
          : h('div', { className: 'xa-control' }, props.children))
    }

    function Switch(props) {
      const on = props.checked === true
      return h('span', { className: 'xa-switch' },
        h('button', {
          className: 'xa-switchControl',
          type: 'button',
          role: 'switch',
          'aria-checked': on,
          'aria-label': props.label,
          disabled: props.disabled,
          onClick: () => props.onChange(!on),
        }, h('span', { className: 'xa-track', 'data-on': on ? 'true' : 'false' },
          h('span', { className: 'xa-thumb' }))))
    }

    /** A text field that commits on blur or Enter, never on each keystroke. */
    function TextField(props) {
      const [draft, setDraft] = useState(props.value ?? '')
      const [focused, setFocused] = useState(false)
      useEffect(() => {
        if (!focused) setDraft(props.value ?? '')
      }, [props.value, focused])
      const commit = () => {
        const next = draft.trim()
        if (next === (props.value ?? '')) return
        props.onCommit(next)
      }
      return h('input', {
        className: props.short === true ? 'xa-input xa-input-short' : 'xa-input',
        type: 'text',
        value: draft,
        maxLength: props.maxLength,
        placeholder: props.placeholder,
        disabled: props.disabled,
        onChange: (event) => setDraft(event.target.value),
        onFocus: () => setFocused(true),
        onBlur: () => { setFocused(false); commit() },
        onKeyDown: (event) => { if (event.key === 'Enter') { event.currentTarget.blur() } },
      })
    }

    /**
     * One phrase row: an input and a "Play" button.
     *
     * The button speaks what is in the input box right now, including text that
     * is not saved yet, so a new wording can be heard before it is committed.
     * An empty box plays the default text for this kind.
     */
    function PhraseRow(props) {
      const { ctx, t, kind, label, field, value, writable, onCommit } = props
      const [draft, setDraft] = useState(value ?? '')
      const [focused, setFocused] = useState(false)
      const [test, setTest] = useState(null)
      useEffect(() => {
        if (!focused) setDraft(value ?? '')
      }, [value, focused])

      const commit = (next) => {
        if (next === (value ?? '')) return
        onCommit(field, next)
      }

      const play = async () => {
        const text = draft.trim()
        if (text.length > 80) {
          setTest({ kind: 'error', text: t('testTooLong') })
          return
        }
        setTest({ kind: 'busy', text: t('testing') })
        try {
          const response = await fetch('/dsh-xiaoai-announcer/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind, text }),
          })
          const body = await response.json().catch(() => ({}))
          if (response.ok && body.ok === true) {
            setTest({ kind: 'ok', text: t('testOk') })
            // A wording that plays well is usually the one to keep; commit it
            // so the next real event speaks the same text. An empty box played
            // the default, so nothing is saved in that case.
            if (text !== '') commit(text)
          } else {
            const reason = body.error ? ` ${body.error}` : ''
            setTest({ kind: 'error', text: `${t('testFailed')}${reason}` })
          }
        } catch (error) {
          setTest({ kind: 'error', text: `${t('testFailed')} ${String(error?.message ?? error)}` })
        }
      }

      return h('div', { className: 'xa-row xa-rowStack' },
        h('div', { className: 'xa-rowText' },
          h('div', { className: 'xa-title' }, label),
          test ? h('div', { className: test.kind === 'error' ? 'xa-testResult xa-testResultError' : 'xa-testResult' }, test.text) : null),
        h('div', { className: 'xa-control', style: { marginTop: '8px' } },
          h('div', { className: 'xa-phrase' },
            h('input', {
              className: 'xa-input',
              type: 'text',
              value: draft,
              maxLength: 80,
              placeholder: props.placeholder,
              disabled: !writable,
              onChange: (event) => setDraft(event.target.value),
              onFocus: () => setFocused(true),
              onBlur: () => { setFocused(false); commit(draft.trim()) },
              onKeyDown: (event) => { if (event.key === 'Enter') event.currentTarget.blur() },
            }),
            h('button', {
              className: 'xa-test',
              type: 'button',
              disabled: !writable || test?.kind === 'busy',
              onClick: () => { void play() },
            }, t('test')))))
    }

    /**
     * The guided sign-in: QR code, speaker choice, connection status.
     *
     * The QR image and every credential stay server-side; this page only
     * drives the routes and shows what they answer.
     */
    function LoginSection(props) {
      const { ctx, t } = props
      const [status, setStatus] = useState(null)
      const [phase, setPhase] = useState('idle')
      const [qrSrc, setQrSrc] = useState('')
      const [loginUrl, setLoginUrl] = useState('')
      const [devices, setDevices] = useState([])
      const [chosen, setChosen] = useState('')
      const [note, setNote] = useState(null)

      const refreshStatus = async () => {
        try {
          const response = await fetch(`${BASE_PATH}/login/status`)
          const body = await response.json().catch(() => ({}))
          if (response.ok && body.ok === true) setStatus(body)
        } catch {}
      }
      useEffect(() => { void refreshStatus() }, [])

      const startScan = async () => {
        setNote(null)
        setDevices([])
        setPhase('starting')
        try {
          const response = await fetch(`${BASE_PATH}/login/qr`, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (response.ok && body.ok === true) {
            // A cache-busting query: the proxy route reads the live session.
            setQrSrc(`${body.qr}?t=${Date.now()}`)
            setLoginUrl(body.loginUrl ?? '')
            setPhase('scanning')
            void waitScan()
            return
          }
          setPhase('idle')
          setNote({ kind: 'error', text: t('scanFailed', { error: body.error ?? '' }) })
        } catch (error) {
          setPhase('idle')
          setNote({ kind: 'error', text: t('scanFailed', { error: String(error?.message ?? error) }) })
        }
      }

      const waitScan = async () => {
        try {
          const response = await fetch(`${BASE_PATH}/login/qr/wait`)
          const body = await response.json().catch(() => ({}))
          if (body.ok === true) {
            setDevices(body.devices ?? [])
            setChosen(body.devices?.[0]?.deviceID ?? '')
            setPhase('picking')
            return
          }
          if (body.error === 'expired') {
            setPhase('idle')
            setNote({ kind: 'error', text: t('scanExpired') })
            return
          }
          setPhase('idle')
          setNote({ kind: 'error', text: t('scanFailed', { error: body.error ?? '' }) })
        } catch (error) {
          setPhase('idle')
          setNote({ kind: 'error', text: t('scanFailed', { error: String(error?.message ?? error) }) })
        }
      }

      const finish = async () => {
        if (chosen === '') return
        setPhase('saving')
        try {
          const response = await fetch(`${BASE_PATH}/login/finish`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ deviceID: chosen }),
          })
          const body = await response.json().catch(() => ({}))
          if (response.ok && body.ok === true) {
            setPhase('idle')
            setDevices([])
            setNote({ kind: 'ok', text: t('saved', { name: body.device?.name ?? '' }) })
            void refreshStatus()
            return
          }
          setPhase('picking')
          setNote({ kind: 'error', text: t('scanFailed', { error: body.error ?? '' }) })
        } catch (error) {
          setPhase('picking')
          setNote({ kind: 'error', text: t('scanFailed', { error: String(error?.message ?? error) }) })
        }
      }

      const signOut = async () => {
        if (typeof window !== 'undefined' && !window.confirm(t('signOutConfirm'))) return
        try {
          const response = await fetch(`${BASE_PATH}/login/signout`, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (response.ok && body.ok === true) {
            setNote({ kind: 'ok', text: t('signedOut') })
            void refreshStatus()
          } else {
            setNote({ kind: 'error', text: t('scanFailed', { error: body.error ?? '' }) })
          }
        } catch (error) {
          setNote({ kind: 'error', text: t('scanFailed', { error: String(error?.message ?? error) }) })
        }
      }

      const busy = phase === 'starting' || phase === 'saving'
      return h('div', null,
        h('div', { className: 'xa-heading' }, t('connection')),
        status === null ? null : (status.ready
          ? h('div', { className: 'xa-desc', style: { paddingBottom: '8px' } },
            t('connected', { name: status.device?.name ?? '', hardware: status.device?.hardware ?? '' }))
          : h('div', { className: 'xa-note' }, t('notConnected'))),
        status?.needsRelogin === true
          ? h('div', { className: 'xa-note' }, t('needsRelogin'))
          : null,
        phase === 'scanning'
          ? h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '16px', padding: '8px 0' } },
            h('img', { src: qrSrc, width: 200, height: 200, alt: 'QR code',
              style: { borderRadius: 'var(--dsw-radius-md)', flex: 'none' } }),
            h('div', { className: 'xa-rowText' },
              h('div', { className: 'xa-title' }, t('scanWaiting')),
              loginUrl === '' ? null : h('div', { className: 'xa-desc' },
                `${t('browserLink')}：`,
                h('a', { href: loginUrl, target: '_blank', rel: 'noreferrer' }, loginUrl))))
          : null,
        phase === 'picking'
          ? h('div', { style: { padding: '8px 0' } },
            h('div', { className: 'xa-title', style: { paddingBottom: '6px' } }, t('pickSpeaker')),
            h('div', { className: 'xa-checks' }, devices.map((device) => h('label', {
              className: 'xa-check', key: device.deviceID,
            },
            h('input', {
              type: 'radio',
              name: 'xiaoai-device',
              checked: chosen === device.deviceID,
              onChange: () => setChosen(device.deviceID),
            }),
            h('span', null, `${device.name}（${device.hardware}）`)))),
            h('div', { className: 'xa-actions' },
              h('button', { className: 'xa-button', type: 'button', disabled: busy || chosen === '', onClick: () => { void finish() } }, t('save'))))
          : null,
        phase === 'idle' || phase === 'starting'
          ? h('div', { className: 'xa-actions' },
            h('button', { className: 'xa-button', type: 'button', disabled: busy, onClick: () => { void startScan() } },
              status?.ready === true ? t('scanAgain') : t('scan')),
            status?.ready === true
              ? h('button', { className: 'xa-button', type: 'button', disabled: busy, onClick: () => { void signOut() } },
                t('signOut'))
              : null)
          : null,
        note === null ? null : h('div', {
          className: note.kind === 'error' ? 'xa-testResult xa-testResultError' : 'xa-testResult',
        }, note.text))
    }

    function Panel(props) {
      const ctx = props.ctx
      const t = useMemo(() => ctx.locale.bind(NS), [ctx])
      const [snapshot, scope] = useFormState(ctx)
      const [status, setStatus] = useState(null)
      const value = snapshot?.value ?? {}
      const writable = snapshot?.writable !== false && snapshot?.status === 'ready'
      const events = Array.isArray(value.events) ? value.events : []

      const commit = useCallback(async (ops) => {
        if (scope === undefined || scope === null) return
        setStatus({ kind: 'saving', text: t('saving') })
        try {
          const ok = await scope.mutate(ops)
          setStatus(ok === true ? { kind: 'ok', text: t('saved') } : { kind: 'error', text: t('saveFailed') })
        } catch {
          setStatus({ kind: 'error', text: t('saveFailed') })
        }
      }, [scope, t])

      const setField = useCallback((field, next) => {
        void commit([{ op: 'set', path: [field], value: next }])
      }, [commit])

      const toggleEvent = (kind, on) => {
        const next = on ? [...events, kind] : events.filter((item) => item !== kind)
        setField('events', next)
      }

      const restoreDefaults = () => {
        void commit(KINDS.map((kind) => ({ op: 'unset', path: [kind.field] })))
      }

      ensureStyle()
      if (snapshot === null) return h('div', { className: 'xa-root' })
      if (snapshot.status === 'unavailable') {
        return h('div', { className: 'xa-root' }, h('div', { className: 'xa-status' }, t('unavailable')))
      }

      const clockValid = (text) => /^(\d{1,2}):(\d{2})$/.test(String(text ?? '').trim())
      const quietFrom = typeof value.quietFrom === 'string' ? value.quietFrom : '23:00'
      const quietTo = typeof value.quietTo === 'string' ? value.quietTo : '07:00'

      return h('div', { className: 'xa-root' },
        h('p', { className: 'xa-intro' }, t('intro')),

        h(LoginSection, { ctx, t }),

        h('div', { className: 'xa-heading' }, t('title')),
        h(Row, { label: t('enabled'), hint: t('enabledHint') },
          h(Switch, { checked: value.enabled !== false, label: t('enabled'), disabled: !writable,
            onChange: (next) => setField('enabled', next) })),

        h(Row, { label: t('events'), hint: t('eventsHint'), stack: true },
          h('div', { className: 'xa-checks' },
            h('label', { className: 'xa-check' },
              h('input', { type: 'checkbox', checked: events.includes('completed'), disabled: !writable,
                onChange: (event) => toggleEvent('completed', event.target.checked) }),
              h('span', null, t('kindCompleted'))),
            h('label', { className: 'xa-check' },
              h('input', { type: 'checkbox', checked: events.includes('subtasks-finished'), disabled: !writable,
                onChange: (event) => toggleEvent('subtasks-finished', event.target.checked) }),
              h('span', null, t('kindSubtasks'))),
            h('label', { className: 'xa-check' },
              h('input', { type: 'checkbox', checked: events.includes('approval'), disabled: !writable,
                onChange: (event) => toggleEvent('approval', event.target.checked) }),
              h('span', null, t('kindApproval'))),
            h('label', { className: 'xa-check' },
              h('input', { type: 'checkbox', checked: events.includes('question'), disabled: !writable,
                onChange: (event) => toggleEvent('question', event.target.checked) }),
              h('span', null, t('kindQuestion'))),
            h('label', { className: 'xa-check' },
              h('input', { type: 'checkbox', checked: events.includes('failed'), disabled: !writable,
                onChange: (event) => toggleEvent('failed', event.target.checked) }),
              h('span', null, t('kindFailed'))))),

        h('div', { className: 'xa-heading' }, t('phrases')),
        h('div', { className: 'xa-desc', style: { padding: '2px 0 4px' } }, t('phrasesHint')),
        h(PhraseRow, { ctx, t, kind: 'completed', label: t('kindCompleted'), field: 'phraseCompleted',
          value: value.phraseCompleted ?? '', placeholder: '', writable, onCommit: setField }),
        h(PhraseRow, { ctx, t, kind: 'subtasks-finished', label: t('kindSubtasks'), field: 'phraseSubtasksFinished',
          value: value.phraseSubtasksFinished ?? '', writable, onCommit: setField }),
        h(PhraseRow, { ctx, t, kind: 'approval', label: t('kindApproval'), field: 'phraseApproval',
          value: value.phraseApproval ?? '', writable, onCommit: setField }),
        h(PhraseRow, { ctx, t, kind: 'question', label: t('kindQuestion'), field: 'phraseQuestion',
          value: value.phraseQuestion ?? '', writable, onCommit: setField }),
        h(PhraseRow, { ctx, t, kind: 'failed', label: t('kindFailed'), field: 'phraseFailed',
          value: value.phraseFailed ?? '', writable, onCommit: setField }),

        h('div', { className: 'xa-heading' }, t('quiet')),
        h(Row, { label: t('quiet'), hint: t('quietHint') },
          h(Switch, { checked: value.quietHours === true, label: t('quiet'), disabled: !writable,
            onChange: (next) => setField('quietHours', next) })),
        h(Row, { label: `${t('quietFrom')} / ${t('quietTo')}`, stack: true },
          h('div', { className: 'xa-control' },
            h(TextField, { short: true, value: quietFrom, maxLength: 5, disabled: !writable || value.quietHours !== true,
              onCommit: (next) => setField('quietFrom', next) }),
            h('span', { className: 'xa-desc' }, '–'),
            h(TextField, { short: true, value: quietTo, maxLength: 5, disabled: !writable || value.quietHours !== true,
              onCommit: (next) => setField('quietTo', next) })),
          (!clockValid(quietFrom) || !clockValid(quietTo)) ? h('div', { className: 'xa-note' }, t('badClock')) : null),

        h(Row, { label: t('speakFailures'), hint: t('speakFailuresHint') },
          h(Switch, { checked: value.speakFailures !== false, label: t('speakFailures'), disabled: !writable,
            onChange: (next) => setField('speakFailures', next) })),

        h('div', { className: 'xa-actions' },
          h('button', { className: 'xa-button', type: 'button', disabled: !writable, onClick: restoreDefaults }, t('reset')),
          status ? h('span', { className: status.kind === 'error' ? 'xa-status xa-statusError' : 'xa-status' }, status.text) : null))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'xiaoai-announcer: dictionaries')

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'xiaoai-announcer',
          order: 120,
          label: () => ctx.locale.bind(NS)('nav'),
          locale: NS,
        }, (props) => h(Panel, { ...props, ctx }))), 'xiaoai-announcer: settings section')
      },
    }
  },
})
