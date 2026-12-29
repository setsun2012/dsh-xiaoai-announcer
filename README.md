# XiaoAi task announcer — a DeepSeek Harness plugin

[中文](README.zh.md) | English

Speak a short phrase on a Xiaomi XiaoAi speaker when a DeepSeek Harness task
completes, needs approval, needs an answer, or fails. Sign in with a QR code
inside DSH Settings — no password, no verification message, no copied cookies.

Pure Node: no Python, no build step, no native modules.

## What it does

- **QR sign-in in Settings** — Settings → XiaoAi announcer → *Sign in with QR
  code*. Scan it with the Mi Home or Xiaomi account app, pick the speaker from
  the list, done. The long-polling URL and every credential stay on the host;
  the page only ever sees the QR image and the speaker list.
- **Announcements** — task completed, approval needed, question needs an
  answer, task failed, and background subtasks finished. One announcement at
  a time, a duplicate guard per session and kind, a queue cap.
- **Editable phrases** — five texts, up to 80 characters each, with a **Play**
  button that speaks the text currently in the input box (saved only after a
  successful play). An empty box plays the default.
- **Quiet hours** — a daily do-not-disturb window, plus a separate switch for
  failure announcements.
- **Sign out, and know when to sign in again** — the settings page has a sign-out
  button, and says so when the saved session has stopped working. The MiNA
  service token is renewed automatically from the stored passToken whenever
  Xiaomi refuses it, so a refresh needs no action.
- **Live settings** — every change applies to the next event without reloading.

## Privacy

- Reads only the event type, the turn-end reason kind, the tool name of a
  `tool/call`, and the session's subagent marker and parent link. Assistant
  messages, prompts, arguments, paths and session content are never sent to
  Xiaomi.
- The only text that reaches Xiaomi is one of the five phrases (or their
  defaults) and the text of a test started from the settings page — all
  written by the user.
- The Xiaomi session token is stored in one data directory outside every
  package install: `%LOCALAPPDATA%\DSH-XiaoAi-Announcer` on Windows,
  `~/.local/share/dsh-xiaoai-announcer` elsewhere. The location is a settings
  field (`dataDir`) and can point anywhere.
- The test and login routes are served by the Harness web server and accept
  same-origin requests only; another site cannot drive the speaker through
  the user's browser.

## Rules and tests

`lib/decide.js` holds every announcement rule and imports nothing from DSH;
`lib/xiaomi.js` is the Xiaomi wire client (QR sign-in, passToken exchange,
MiNA device list and TTS, with one automatic token refresh); `lib/login-route.js`
and `lib/test-route.js` hold the settings page's routes. Run `npm test`
(Node's built-in test runner, 45 checks, no dependencies beyond the schema
package).

The QR sign-in flow follows the published `longPolling/loginUrl` sequence of
[PiotrMachowski/Xiaomi-cloud-tokens-extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor) (MIT).

## Installation

In DSH, install this package through the plugin manager or the plugin market.
The plugin is tested with DSH 0.3.0-rc.4; the settings routes opt out of the
new route authentication gate and keep their stricter same-origin check.
`@deepseek-ai/schemastery` is a regular dependency installed with the package.

## Removal

Remove the plugin in DSH, then delete the data directory named above if you
want the stored session gone. Deleting the local token does not revoke it;
use the Xiaomi account's signed-in devices page for that.

## License

This project is licensed under the custom **MIT-NC-NoClaude License** in
[`LICENSE`](LICENSE). It permits non-commercial use only and prohibits using
the project or substantial portions of it with Claude, including Claude
training, evaluation, benchmarking, retrieval, or model-development uses.
This is not the standard MIT License and is not an OSI-approved open-source
license. The license change applies to this version and later versions; prior
versions already distributed under MIT retain their original MIT grant.
