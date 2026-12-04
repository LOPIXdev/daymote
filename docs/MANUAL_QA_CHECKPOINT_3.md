# Manual QA Checkpoint 3 and SFIX.1

Checkpoint 3 combines manual desktop web QA for SP5.4 and SP6.1. The owner ran it on commit `38a0d42` (SP6.1). SFIX.1 is a narrow fix for the two functional findings. It is not a phase transition. SP6.2 has not started.

## Environment

The checkpoint used an isolated local environment that Codex prepared under the ignored folder `data/checkpoint-3-0e82eec5`. It contains a production Vite build served by `vite preview` on `127.0.0.1:18476`, a loopback FastAPI process, a separate SQLite database and media root, a per-run owner credential and a dedicated Chrome profile. The browser was desktop Chrome on Windows 11 in an ordinary tab, not an installed PWA. SFIX.1 did not read the owner credential, the database, the media root or the service logs, and did not stop, rebuild or alter that environment. All agent evidence uses synthetic fixtures in disposable storage.

## Owner-reported outcomes

These results were observed manually by the owner within the scope they exercised. No agent executed them.

| Area | Outcome |
| --- | --- |
| Authentication, session persistence, navigation, logout | Passed |
| Turkish text, keyboard input in the Dictation field | Passed |
| Photo import, audio import, video import, drag and drop | Passed |
| Real microphone recording | Passed |
| Private playback after reload, seeking in a roughly 60 MB MP4, original download | Passed |
| Offline capture and reconnect synchronization | Passed |
| Manual journal revisions, original preservation, date navigation, Copy day, deletion | Passed |
| Responsive navigation | Passed |
| Screenshot paste (Win+Shift+S, then Ctrl+V in the Media capture area) | Failed at `38a0d42` (MQA-01). **Passed on owner retest of the SFIX.1 build** |
| Playback readiness after audio upload | Failed at `38a0d42` (MQA-02); F5 recovered. **Passed on owner retest of the SFIX.1 build** |

### Not verified at this checkpoint

These remain open. Their deferred QA IDs are unchanged.

- Native Android phone and Wear OS hardware (DQA-001, DQA-002, DQA-008–DQA-012; Checkpoint 2 remains deferred to final QA after SP7.3).
- An installed desktop PWA and physical iPhone Safari or Home Screen use (DQA-003, DQA-004).
- An actual OS dictation engine. Only keyboard input into the Dictation field was observed.
- Revision restore and cancel, and manual revision conflict handling.
- Firefox and Safari.
- Real clipboard paste and worker recovery in an installed desktop PWA, Safari or iOS. The retest covered desktop Chrome in an ordinary tab only.

### Final UX design note

The owner asked for direct microphone shortcuts, such as starting an audio recording from a single control. This is a design note for final UX work. It was not an SFIX.1 requirement and was not implemented.

## MQA-01: real screenshot paste fails

**Symptom.** After Win+Shift+S, Ctrl+V in the Media capture area produced no attachment and no message. Drag and drop and file selection worked.

**Root cause: implementation defect.** The capture area's `onPaste` handler returned early unless `event.target === event.currentTarget`. Chromium picks a clipboard event's target from the current selection. A pointer click on the area, either on its heading text or its padding, focuses the area but leaves the caret in the `<strong>` heading text node. The real paste event therefore targets the `<strong>` child and bubbles to the area, and the guard silently dropped it. Earlier tests dispatched a synthetic `ClipboardEvent` directly on the area, so they never exercised this path. A scratch reproduction in Chrome 158 confirmed it. Clicking the heading or padding produced `target = <strong>`, while keyboard-only focus produced `target = area`. In every case the real clipboard payload was one `file:image/png` item with no string items, which the existing validation accepts.

**Correction.** In `web/src/MediaComposer.tsx`, the guard now ignores only paste events whose target is editable: an `input`, `textarea` or `select`, or a contenteditable element. Events from the area itself and from its non-editable children reach the existing pipeline: one-image validation, byte inspection, review, the optional note and explicit Send to durable staging. The area has no editable descendants. The review note and the Text composer are outside it, so ordinary text paste is unchanged. Nothing reads the clipboard outside a user paste event, and nothing is uploaded without Send.

**Regression coverage.** `web/tests/desktop-browser.mjs` writes a synthetic PNG with `navigator.clipboard.write`, clicks the area's heading text with the mouse, and presses a real Ctrl+V through Chromium's keyboard path. It then asserts focus, the photo review, the `screenshot.png` name and that nothing was posted. It also pastes text with a real Ctrl+V into the review note, checks the value and removes the attachment. The existing synthetic checks for empty, mixed, multiple and unsupported input, editable fields and exact upload remain. This is Chromium's own clipboard and paste dispatch in headless Chrome. **It is not a verification of Windows Snipping Tool output or of an OS clipboard handover in headed desktop Chrome.** The browser gate writes synthetic data to the host clipboard during this scenario, as the existing long-text copy check already did.

## MQA-02: playback reported that the service worker was missing

**Symptom.** After an audio upload, Today and Entry detail showed *"Playback needs the Daymote service worker. Reload the app online when it is ready."* A normal F5 fixed it, and audio and video playback then worked.

**Analysis.** The worker activates once. Its `activate` handler calls `clients.claim()`, so a normal first visit becomes controlled without a reload. `usePlaybackAccess` already follows `controllerchange`. A hard reload (Ctrl+F5) loads the document without the service worker by design, so `navigator.serviceWorker.controller` stays `null`. The registration is already active, so `activate` and its claim never run again, and the page stayed uncontrolled until a normal reload. The owner had used Ctrl+F5 earlier in the checkpoint while testing persistence. The scratch reproduction confirmed that the page stays uncontrolled after an `ignoreCache` reload and becomes controlled after a claim. Conclusion: the earlier Ctrl+F5 triggered it. Normal first-load activation did not. The missing recovery path is an implementation defect, because playback did not recover once the worker was ready.

**Correction.**

- `web/scripts/worker.js` adds a `message` handler. For `{ kind: 'daymote-claim' }` from a window client, it calls `clients.claim()` and ignores claim errors.
- `web/src/App.tsx`: after `navigator.serviceWorker.ready`, an uncontrolled page posts `daymote-claim` to `registration.active`. The existing `controllerchange` listener re-renders the players with no reload.

The claim affects control only. Player grants still go to the exact requesting window and session generation, the cookie and `X-CSRF-Token` forwarding is unchanged, ranges pass through unchanged, private responses are not cached and the shell cache is unchanged. If registration fails or workers are blocked, nothing is claimed. The honest fallback message and authorized download still apply. The existing workers-blocked scenario still passes.

**Regression coverage.** After the mixed-media uploads, `web/tests/desktop-browser.mjs` performs a CDP `Page.reload({ ignoreCache: true })`. An init script asserts that the new document started uncontrolled. The test then waits for a controller without another reload and asserts that the fallback message is absent. The existing checks follow: native audio and video players, worker-forwarded `Range` and CSRF on `206` responses, a decoded video frame and seeking.

## Automated verification (SFIX.1)

Windows 11, Node 26.13.1, Chrome 158 headless via Playwright Core 1.62.1, with a disposable API, SQLite database and media root.

| Command (from `web/`) | Result |
| --- | --- |
| `npm.cmd test` | Exit 0. 20 passed |
| `npm.cmd run build` | Exit 0. TypeScript, Vite and the versioned `sw.js` (`daymote-shell-e46608c827d005df`) |
| `npm.cmd run test:browser` | Exit 0. All 26 scenario groups passed, including the two new regressions |

Backend, Android and native suites were not run. SFIX.1 changes only web client code, the web worker, web tests and documentation.

## Changed files

`web/src/MediaComposer.tsx`, `web/src/App.tsx`, `web/scripts/worker.js`, `web/tests/desktop-browser.mjs`, `docs/client-contract.md`, `docs/DEFERRED_QA_REGISTER.md`, and this document (new).

## Disposition

| Finding | Status |
| --- | --- |
| MQA-01 | **Resolved.** Fixed with a Chromium keyboard-paste regression. The owner's manual retest with a real Win+Shift+S capture passed |
| MQA-02 | **Resolved.** Fixed with a hard-reload regression. The owner's manual retest of playback recovery passed |

## Owner retest result

The owner reported that both retests passed. They used a fresh isolated production build of the SFIX.1 changes, since committed unchanged as `fd4c0f5`, under the ignored folder `data/sfix1-retest-4322b294`: version `daymote-shell-e46608c827d005df`, `127.0.0.1:18478`, an empty SQLite database and media root, a per-run credential and a dedicated Chrome profile. Codex's checkpoint-3 environment was neither reused nor read.

- **MQA-01: passed.** A real Windows screenshot paste reached the existing review and staging pipeline.
- **MQA-02: passed.** Playback recovered without a manual reload.

These are owner-observed results in desktop Chrome on Windows 11 in an ordinary tab. After the retest, both disposable environments were shut down through their stop request: `checkpoint-3-0e82eec5` and `sfix1-retest-4322b294`. Both wrote `stopped.txt`, deleted their credential file and released ports 18476 and 18478. No service or QA Chrome process remained. The folders remain under the ignored `data/` directory for the owner to delete.

The procedure below is kept for reference.

## Owner retest procedure (two findings only)

Use only non-personal content, such as a screenshot of an empty Notepad window and a few seconds of silence or a tone. The steps rebuild the existing checkpoint folder's production build from the SFIX.1 working tree. The existing QA journal and media remain in that folder.

**1. Stop, rebuild and restart.** Close every Daymote QA Chrome window first. Run `stop-qa.cmd` and wait for `stopped.txt` to appear.

```powershell
& 'C:\lopix\daymote\data\checkpoint-3-0e82eec5\stop-qa.cmd'
```

```powershell
$qa = 'C:\lopix\daymote\data\checkpoint-3-0e82eec5'; Remove-Item "$qa\stop.request", "$qa\stopped.txt" -ErrorAction SilentlyContinue; Remove-Item "$qa\dist" -Recurse -Force; Copy-Item 'C:\lopix\daymote\web\scripts\worker.js', 'C:\lopix\daymote\web\scripts\build-worker.mjs' "$qa\scripts\" -Force; & 'C:\Program Files\nodejs\node.exe' "$qa\vite.mjs" build 'C:\lopix\daymote' $qa; & 'C:\Program Files\nodejs\node.exe' "$qa\scripts\build-worker.mjs"
```

Then start the services in a separate PowerShell window and keep it open. `stop.request` must be deleted first, as above, or the services exit immediately.

```powershell
& 'C:\lopix\daymote\.venv\Scripts\python.exe' -I 'C:\lopix\daymote\data\checkpoint-3-0e82eec5\run.py' 'C:\Program Files\nodejs\node.exe'
```

A restart writes a new owner credential to `owner-credential.txt`. Open the QA browser with `open-qa.cmd` and sign in. Wait about five seconds, close the window and open it again with `open-qa.cmd`. The rebuilt worker then replaces the previous one. Optional check in the DevTools console: `await caches.keys()` should list `daymote-shell-e46608c827d005df`.

**2. MQA-01: screenshot paste.**

1. Go to Capture, then Media.
2. Press Win+Shift+S and snip a non-personal region.
3. Click the text **Paste an image or drop a file** and press Ctrl+V. Expected: **Review photo** appears with `screenshot.png` and a preview. Choose **Remove attachment**.
4. Snip again, Tab to the area, press Ctrl+V and then **Send**. Expected: one entry is delivered, and Settings shows the latest media receipt as Synced.
5. Copy a word of text and press Ctrl+V in the Text editor or the Optional note. Expected: the text pastes normally and no attachment appears.

**3. MQA-02: playback readiness.**

1. Open Today on a day with an audio entry and press Ctrl+F5. Expected: the card shows **Open audio player**. The service-worker message either does not appear or clears within about a second without F5. Open the player and play.
2. Without reloading, record or import a short synthetic audio clip and Send it. Open Today and then Entry detail. Expected: the players open and play with no reload.

Afterwards, stop the services with `stop-qa.cmd`. Report any step that fails, with the visible message.
