# Daymote RC0 — Development Complete / Manual QA Pending

**Engineering status: RC0 — Development Complete / Manual QA Pending (suggested PASS — DEFERRED QA).** The cumulative automated regression passed from the current source on disposable stores, credentials and ports. No known critical shared security, data-loss, contract or build blocker remains.

This is an engineering record, not a release certificate. The following are still pending:

- physical device and installed-browser acceptance;
- a real host with TLS;
- live AI provider approval;
- final branding;
- signed distribution and any public release.

No production deployment, signing, tag, store submission or public demo was created.

## Source provenance and scope

| Item | Value |
| --- | --- |
| Repository | Daymote, branch `main`, local checkout `C:\lopix\daymote` |
| Pre-commit HEAD | `4dcc334` (`SP7.2 - Harden reliability privacy and deployment baseline`), clean at SP7.3 entry |
| SP7.3 working tree | One bounded Android fix (`android/mobile/src/main/kotlin/dev/lopix/daymote/mobile/DaymoteApp.kt`) plus documentation. Nothing staged or committed. The owner commits after review, so no SP7.3 SHA is recorded here. |
| Predecessor | Reviewed source imported once from DropI SF.4 `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` ([foundation import](foundation-import.md)). DropI stays read-only provenance. Daymote uses its own app IDs, origins, databases, media roots, credentials, pending data and debug signing material. No DropI account, data or physical evidence counts as Daymote acceptance. |
| Phase history | SP1–SP5 handoffs in [docs/handoffs](handoffs/); [SP6 handoff](handoffs/SP6_HANDOFF.md); SP7.1 [integration verification](integration-verification.md); SP7.2 [security baseline](security-baseline.md); [SP7 handoff](handoffs/SP7_HANDOFF.md) |

## Toolchain and dependency versions

| Layer | Versions observed in this run |
| --- | --- |
| Host | Windows 11 Home (10.0.26300) |
| Backend | Python 3.12.10, SQLite 3.49.1, FastAPI 0.165.0, Starlette 1.10.0, Pydantic 2.14.4, Uvicorn 0.54.0, HTTPX2 2.16.2 (pinned in `backend/requirements.txt`) |
| Web | Node 26.13.1, npm 11.20.0, React and React DOM 19.3.1, Vite 8.4.0, TypeScript 5.9.3, Playwright Core 1.62.1, installed Google Chrome 158.0.8127.108 (headless) |
| Android | Microsoft OpenJDK 17.0.21.1, Gradle 8.13 (offline), Android Gradle Plugin 8.13.2, Kotlin 2.2.21, Compose BOM 2025.08.01, WorkManager 2.10.5, OkHttp 4.12.0, SDK and Build Tools 35 / 35.0.0, minSdk 31, targetSdk 35 |
| Emulator | Read-only AVD `Daymote_SP41`, Android API 37 x86_64 phone image, private ADB server on 18590, airplane mode, Wi-Fi off, `-audio none`, emulated cameras |

## Commands and results

All commands ran from the repository root on this host. Every store, credential, port and browser profile was disposable, and all content was synthetic. Logs are outside the repository.

| Gate | Command | Result |
| --- | --- | --- |
| Backend unit, API, storage, media, auth, revision, AI, integration, security and backup | `.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v` | Exit 0, **131 tests OK** (about 41 s), including the SP7.1 real-socket integration test and the SP7.2 security suite. Dense-day observation: 1,200 records in 12 pages, insert 6.7 s, page reads 0.14 s. This is not a scalability claim. |
| Web unit | `npm.cmd --prefix web test` | Exit 0, **24/24 pass** |
| Web typecheck and production build | `npm.cmd --prefix web run build` (`tsc --noEmit`, Vite, service-worker build) | Exit 0 |
| Browser integration | `npm.cmd --prefix web run test:browser` | Exit 0, **35 PASS lines**, headless Chrome against a disposable API and preview |
| Kotlin JVM suites | `gradle -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun` | BUILD SUCCESSFUL. JUnit counts are below. |
| Debug APKs, test APKs, merged manifests | `gradle … :mobile:assembleDebug :wear:assembleDebug :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :mobile:processDebugMainManifest :wear:processDebugMainManifest` | BUILD SUCCESSFUL |
| Kotlin live loopback | `.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py <gradle> -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --tests dev.lopix.daymote.nativecapture.CrossClientLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun` | Exit 0, **7 live tests, 0 skipped, 6 PASS lines** over real loopback HTTP, SQLite and the private media store |
| Release manifests | `.\.venv\Scripts\python.exe tools\check_release_manifests.py` | Exit 0. Phone and Wear release: cleartext `false`, backup `false`, not debuggable. Debug: cleartext `true` for disposable local use. |
| Production-like local runtime | `.\.venv\Scripts\python.exe tools\production_like_check.py` | Exit 0, **10/10 PASS**: Secure cookie, origin refusal, CLI token, storage lock, forced restart, secret rotation, no secrets in output |
| APK integrity | Build Tools 35.0.0 `apksigner verify --print-certs` and `aapt2 dump badging` / `dump xmltree` | Both debug APKs verify (APK Signature Scheme v2, one signer). The signer is the private Daymote debug keystore under the ignored `android/build/sp41-tools/android-user`, with certificate SHA-256 `01c36f81…f3c5`. This is debug signing only, not release signing. |
| Emulator instrumentation and smoke | `run_sp42_emulator.ps1` (ignored local harness under `android/build/sp41-tools/`), final run from a scratch copy that adds one readiness wait | Final run exit 0. Phone instrumentation `OK (3 tests)`, native instrumentation `OK (6 tests)`, and 6 smoke PASS lines: emulated camera photo, silent virtual microphone audio, emulated camera video, a mixed-media server day with a phone-only Pending row, private photo and ranged video playback (prepared 5,541 ms, completed at 5,520 ms), and confirmed phone delete. |

**JVM counts (final run after the fix):**

| Module | Tests | Failures | Skipped |
| --- | --- | --- | --- |
| core | 18 | 0 | 4 |
| native | 15 | 0 | 2 |
| mobile | 52 | 0 | 1 |
| wear | 8 | 0 | 0 |

The 7 skips are the live-only tests. They ran in the Kotlin live loopback row, 7 tests with 0 skipped.

### Defects and run events in SP7.3

1. **Phone Connection URL autocorrection (fixed, bounded).** On the first two emulator gate runs, the emulator keyboard rewrote the typed `…/api/v1` as `…/API/v1`. The phone correctly rejected it ("Use an API base URL ending in /api/v1."), but enrollment could not complete. API routes are case-sensitive, and the phone URL field requested `KeyboardType.Uri` with autocorrect still enabled. The Wear field already disabled it. The fix adds `autoCorrectEnabled = false` to the phone field (one line in `ConnectionPane`). The JVM suites, assembles, live loopback, manifest check and full emulator gate were rerun afterwards and passed. The real-keyboard check stays under DQA-010.
2. **Emulator readiness (harness, not product).**
   - **Symptom:** on two cold boots the guest refused the unchanged recorder instrumentation test microphone access. The audio policy logged "missing perms for source 1", although the runtime grant had been logged earlier.
   - **Cause:** logcat showed the guest's audio service received `PACKAGE_ADDED` for Daymote only after all three recorder attempts, so its permission cache was stale. The same AVD, APK and harness had passed in SP7.1.
   - **Resolution:** the final run used a scratch copy of the harness that waits for `am wait-for-broadcast-idle` after the grant. The test itself was not changed. The ignored local harness was left unmodified. Add the same wait there before reuse.
3. **No other failure.** Backend, web and browser gates passed on the first run.

## Artifacts and local run

| Artifact | Path (ignored build output) |
| --- | --- |
| Web production output | `web/dist/`: index.html, hashed JS (≈321 kB, 99.6 kB gzip) and CSS, `manifest.webmanifest`, `sw.js` with a versioned `daymote-shell-*` cache that lists only the 7 shell files, plus icons |
| Phone debug APK | `android/mobile/build/outputs/apk/debug/mobile-debug.apk` (`dev.lopix.daymote.mobile`, versionName 0.1, code 1) |
| Wear debug APK | `android/wear/build/outputs/apk/debug/wear-debug.apk` (`dev.lopix.daymote.wear`, label "Daymote for Wear OS", `com.google.android.wearable.standalone=true`, `android.hardware.type.watch`) |
| Instrumentation APKs | `android/mobile/build/outputs/apk/androidTest/debug/mobile-debug-androidTest.apk`, `android/native/build/outputs/apk/androidTest/debug/native-debug-androidTest.apk` |
| Synthetic screenshots (inspected) | `web/build/sp5.1`, `sp5.3`, `sp5.4`, `sp6.3`, `sp7.1` (regenerated by the browser suite); `android/build/sp41-tools/screenshots/sp42-*.png`, `sp43-*.png` (emulator run) |

**Permissions in the merged debug APKs.**

- Phone:
  - `INTERNET` and `RECORD_AUDIO`;
  - `WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `RECEIVE_BOOT_COMPLETED` and `FOREGROUND_SERVICE`, added by WorkManager;
  - an app-private `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`;
  - the microphone feature is not required.
- Wear: the same set without `RECORD_AUDIO`. Wear dictation uses the system speech UI.
- Both: `allowBackup="false"`.

To run locally with disposable data, follow [runtime](runtime.md):

1. Set the variables below in the process environment with a fresh temporary `DAYMOTE_DB_PATH`.
2. Start `.\.venv\Scripts\python.exe -m backend.run` (loopback 18470).
3. Run `npm.cmd --prefix web run build`, then `npm.cmd --prefix web run preview` (18472), with `DAYMOTE_SECURE_COOKIE=false` and `DAYMOTE_WEB_ORIGIN=http://127.0.0.1:18472`.
4. Issue device tokens with `python -m backend.admin --db <path> issue-device phone|capture`.

## Configuration requirements (names only)

- **Required:** `DAYMOTE_OWNER_SECRET` (43–128 URL-safe characters) and `DAYMOTE_WEB_ORIGIN` (exact HTTPS origin, or loopback HTTP with `DAYMOTE_SECURE_COOKIE=false`).
- **Usual:** `DAYMOTE_DB_PATH`, `DAYMOTE_MEDIA_ROOT`, `DAYMOTE_SECURE_COOKIE`, `DAYMOTE_JOURNAL_ZONE`, `DAYMOTE_MEDIA_QUOTA_BYTES` (at least 160 MiB) and `DAYMOTE_MEDIA_STAGING_QUOTA_BYTES` (at least 80 MiB).
- **Optional, disabled by default:** `DAYMOTE_AI_PROVIDER`, `DAYMOTE_AI_MODEL`, `DAYMOTE_AI_API_KEY`, `DAYMOTE_AI_TIMEOUT_SECONDS` and `DAYMOTE_AI_ENDPOINT`.
- **Test-only, never for an installation:** `DAYMOTE_TEST_API_PORT`, `DAYMOTE_TEST_BROWSER`, `DAYMOTE_LIVE_PORT` and `DAYMOTE_API_PROXY_TARGET`.

Values live only in the supervisor's environment. `.env.example` has empty secret placeholders.

## Capability matrix

Columns:

- **Implemented** — code exists.
- **Automated integration** — real loopback API, SQLite and media store driven by tests.
- **Mocked or emulated** — fakes, simulated browser inputs or the emulator.
- **Physical verified** — Daymote evidence on real hardware. Every entry is owner-reported, historical and desktop-only.
- **Unverified** — open, with its deferred QA ID.

| Capability | Implemented | Automated integration | Mocked or emulated | Physical verified | Unverified |
| --- | --- | --- | --- | --- | --- |
| Web fast text capture, offline queue, replay | Yes | Browser suite, SP7.1 cross-client | Offline and lost-reply injection in Chromium | Owner-reported desktop Chrome: SP2.4 dev server; Checkpoint 3 at `38a0d42` (offline capture and reconnect) | Installed PWA, iPhone, Android Chrome (DQA-003, DQA-004) |
| Web photo, audio and video file upload, paste and drop, Pending/Uploading/Synced, exact bytes | Yes | Browser suite with exact PNG, WAV and MP4 readback, ranged playback, decoded frame | Synthetic ClipboardEvent and DataTransfer; mocked recorder; generated Web Audio stream | Owner-reported Checkpoint 3: imports, drag and drop, microphone recording, playback; SFIX.1 retest of real screenshot paste in an ordinary tab | Installed PWA clipboard, Safari and iOS, real codecs (DQA-003, DQA-004, DQA-008, DQA-009) |
| Shared day timeline, date navigation, mobile viewport | Yes | Browser suite at 320–1440 px; signed pagination; journal-zone midnight | Simulated safe area and reduced motion | Owner-reported Checkpoint 3: navigation and responsive layout | Real mobile keyboards and screen readers (DQA-003, DQA-015) |
| Original and Refined journal, manual revision, conflict | Yes, on web and phone (phone edits text only) | Browser suite; SP7.1; Kotlin live accepted-revision read | — | Owner-reported Checkpoint 3: manual revisions and original preservation | Device keyboards and installed browsers (DQA-002–004, DQA-010) |
| AI proposal, review, accept, reject, failure isolation | Yes: real Chat Completions adapter, disabled by default | Browser suite and backend through the test-only harness: real adapter, scripted in-process transport | Scripted provider and fake refiner | None | **Live provider never contacted** (DQA-013, DQA-014, DQA-015) |
| Private asset access, `no-store`, delete without resurrection | Yes | Backend security matrix; browser; Kotlin live delete; SP7.1 | — | Owner-reported Checkpoint 3: deletion and private playback | Hosted proxy and TLS (DQA-005) |
| Android phone text and dictation capture, outbox | Yes | Kotlin live loopback; SP7.1 native drains | ViewModel fakes for speech; emulator smoke | **None.** Checkpoint 2 was deferred. | DQA-002, DQA-010 |
| Android phone photo, audio, video, picker, playback, delete | Yes | Kotlin live media chain with byte equality | JVM camera, recorder and picker fakes; emulated camera; silent virtual microphone; emulator playback | None | DQA-008, DQA-009, DQA-011, DQA-012 |
| Independently scoped clients (owner, phone, capture-only) | Yes | Backend route matrix; SP7.1 cross-client; Kotlin live | — | None | Cross-device real networks (DQA-016) |
| Wear OS capture-only prototype | Yes: standalone dictation and text, scoped queue, delivery feedback | Capture-only HTTP contract via Kotlin live and backend | JVM tests (8); no Wear AVD exists | None (DropI watch evidence does not count) | DQA-001 (optional prototype) |
| Backup, restore, startup safety | Yes | Backend snapshot and restore into a fresh path; fail-closed startup; production-like restart | Disk-full and crash injection | None | Hosted restore drill (DQA-007) |
| Hosted TLS, proxy, signing | Runbook only | Production-like loopback check | — | None | DQA-005, DQA-006 |

## Smoke path coverage (this run)

Each item maps to executed automated evidence. Simulated recorder and camera input remains simulation.

| Smoke item | Evidence |
| --- | --- |
| Fast capture text | Browser "login, installability…", SP7.1 cross-client web capture; Kotlin live |
| Valid photo, audio and video upload; Pending, Uploading and Synced | Browser "production Media delivery…", "media offline Blob staging…"; emulator photo, audio and video Pending; Kotlin live media chain |
| Idempotent replay | Browser "lost acknowledgement…", SP7.1 lost-ack replay; backend integration |
| Original byte preservation | Browser exact PNG, WAV and MP4 readback; Kotlin live owner byte equality; backend snapshot digests |
| Shared day across independently scoped clients | SP7.1 browser, backend and Kotlin cross-client day |
| Date navigation | Browser "real signed pagination…, date selection, previous/next" |
| Manual refined edit | Browser "offline draft preservation, real stale version conflict…" |
| Fake-provider proposal, review, accept and reject | Browser SP6.3 phases (harness) |
| Provider disabled and failure isolation | Browser "disabled provider…", "provider failure, risky candidate…" |
| Private asset access | Backend route matrix; browser authenticated download; emulator authorized photo and ranged video |
| Explicit delete, no resurrection | Browser confirmed deletion with 404; SP7.1 resurrection `409 memory_deleted`; emulator phone delete; Kotlin live tombstone |
| Browser paste and drop, mobile viewport | Browser "keyboard-focused synthetic paste/drop…", 320–1440 px layouts |

**Screen coverage and inspection.** The headless suites and the emulator smoke generated synthetic screenshots, and representative ones were inspected:

- web mixed day at mobile width;
- the SP7.1 cross-client Refined day at desktop width;
- the phone mixed-media day;
- phone video detail.

None showed a layout defect. The phone video detail showed a decoded non-black frame on the emulator, whereas earlier emulator runs captured a black surface. That is emulator evidence only, and DQA-012 stays open.

**UI notes, not defects.**

- Web shows "Synced" for text entries and "In journal" for entries with media. These are deliberate, distinct labels in `Timeline.tsx`.
- Original text with leading whitespace is shown as stored.
- Screenshots and compilation prove nothing about real-world ergonomics, accessibility certification or camera and codec compatibility.

## Known limitations and exclusions

- **Out of V1 scope:** smart glasses, generic file attachments, advanced watch audio, Tiles and complications, multi-user registration, native iOS, Android AI actions and a share target.
- **Wear** is a bounded capture-only prototype with no on-watch reading or editing. No Wear AVD or watch was used.
- **iPhone** is supported only as responsive web within verified Safari capabilities. None has been verified on hardware yet (DQA-003).
- **Media:**
  - accepted formats are the allowlisted containers only;
  - HEIC/HEIF photos and HEVC in QuickTime are rejected;
  - only signatures are checked, not codec playability;
  - there is no transcoding and no chunked or resumable transport.
- **Branding:** the PWA icons and inline mark are placeholders (DQA-017).
- **Browsers:** Firefox and WebKit were never automated.
- **SP7.2 low-severity items:**
  - no login rate limit (proxy guidance only);
  - app-wide cleartext in debug APKs (restricted in code to loopback and private IPv4);
  - `frame-ancestors` and HSTS headers must come from the proxy.
- **AI client state:** proposal state lives in the signed-in tab, and there is no client cancellation.

## Security and privacy baseline

SP7.2 found no Critical or High defect ([security baseline](security-baseline.md), 26 findings). In this run:

- the route authorization matrix, CORS, error-body, fail-closed startup, snapshot round-trip, disk-full and log-redaction tests passed in the backend suite;
- the release manifests deny cleartext, debugging and backup;
- the worker caches only shell files;
- the production-like check found no secrets in output.

Not done: Git-history secret scan, dependency advisory audit and TLS testing (DQA-005).

## AI: adapter versus live provider

| Aspect | Status |
| --- | --- |
| Adapter | Implemented: one allowlisted provider (`deepseek` Chat Completions, fixed endpoints), JSON mode, bounded input and output, timeout, single pending call, no tools, no redirects. Production builds construct no fake refiner. |
| Automated evidence | A local loopback HTTP server and a scripted in-process transport through the real adapter and parser, plus API lifecycle and browser review flows |
| Live provider | **Not configured, not contacted, not verified.** No key exists in the repository or environment. `/api/v1/ai/status` reports `not_configured` by default. |
| Release and portfolio claim | Conditional. Describe AI as an implemented, disabled-by-default adapter until DQA-014 (provider decision, data policy, consent) and DQA-013 (live synthetic smoke and fidelity review) pass. A fake output must never be presented as a real AI demo. |

## Release status

| Track | Status |
| --- | --- |
| Engineering and automated regression | **PASS — DEFERRED QA (RC0 — Development Complete / Manual QA Pending)** |
| Physical core acceptance (Android phone, browsers, PWA, iPhone, cross-device) | **HOLD.** No manual QA was performed in SP7.3, and Checkpoint 2 remains deferred. |
| Wear OS physical acceptance | HOLD, prototype. It does not block the core release while shared data integrity and permissions hold. |
| Real AI provider | CONFIGURATION / VERIFICATION PENDING |
| Final visual identity and portfolio material | PENDING (DQA-017) |
| Production hosting, TLS, restore drill, signed distribution | HOLD, needing separate approval and testing (DQA-005, DQA-006, DQA-007) |
| Public portfolio release | Not approved |

**Remaining release blockers.** The finalization groups in the [Deferred QA register](DEFERRED_QA_REGISTER.md#finalization-groups) organize these:

- Group A: Android phone hardware;
- Group B: browsers, PWA and iPhone;
- Group C: cross-device on a real host;
- Group E: host, TLS, restore and release signing;
- Group D: provider approval and live smoke, required only if AI is enabled or claimed;
- Group F: branding before any public portfolio release;
- Group G: Wear hardware, which is optional.

## Synthetic demo path for a future reviewer

This path has not been executed as a manual test. Use synthetic content only, on a disposable store:

1. Create an empty private temporary directory. Set `DAYMOTE_DB_PATH` to a new file inside it, `DAYMOTE_OWNER_SECRET` to a fresh `secrets.token_urlsafe(32)`, `DAYMOTE_SECURE_COOKIE=false` and `DAYMOTE_WEB_ORIGIN=http://127.0.0.1:18472`. Leave the AI variables empty.
2. Start the API (`python -m backend.run`) and the production preview (`npm.cmd --prefix web run build`, then `preview`). Sign in at `http://127.0.0.1:18472` with the generated secret.
3. Capture a short text and attach the synthetic `backend/tests/fixtures/sp34/photo.png`, `tone.wav` and `clip.mp4`. Watch Pending, then upload, then the journal state. Play the audio and video, and download the photo for a byte comparison.
4. Issue a phone token and a capture token with `backend.admin`. POST one text with each through raw HTTP, as in `backend/tests/test_integration.py`. Refresh the day and confirm capture order, and that the capture token cannot read.
5. Switch to Refined Journal, edit one entry, and confirm Original Timeline is unchanged. Open **Suggest edits with AI** and confirm the truthful disabled state. Proposals can only be demonstrated through the test harness and must be labelled as simulated.
6. Delete one entry and confirm that a replay of its create returns `409 memory_deleted`.
7. Stop the API and run `backend.backup create`, then `restore`, into a new directory. Start the API on the restored pair and confirm the same day.
8. Delete the temporary directory.
