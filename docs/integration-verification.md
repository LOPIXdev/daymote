# Daymote integration verification (SP7.1)

This report records the SP7.1 system integration run. It covers the Python/FastAPI/SQLite backend with its private media store, the React PWA, the Kotlin `:core`, `:native`, `:mobile` and `:wear` modules, and the optional AI provider adapter.

**Suggested status: PASS — DEFERRED QA.** Every scenario below ran against isolated, disposable state with synthetic content. Physical devices, installed browsers, hosted TLS and a live AI provider were not used. Those gates stay open in the [deferred QA register](DEFERRED_QA_REGISTER.md). This report is not a release certificate.

- **Pre-step HEAD:** `03c2d77` (SP6.3) on `main`, parent `0a977ac`. The working tree was clean at entry. The SP6.3 commit matched the 19-file inventory in the [SP6 handoff](handoffs/SP6_HANDOFF.md).
- **Run date and host:** 5 December 2026, on Windows 11.
- **Toolchain:** Python 3.12, Node 26.13.1, Chrome 158 headless through Playwright Core 1.62.1, JDK 17.0.21.1+2, Gradle 8.13 (offline) and Android SDK 35. The emulator used an API 37 system image.

## Integration boundaries

| Boundary | Contract | Exercised by |
| --- | --- | --- |
| Owner browser session to the API: cookie, CSRF and exact Origin | [Auth](auth-contract.md) | Chromium (real UI) and raw HTTP in `test_integration.py` |
| Phone and capture-only bearer credentials to the API | [Auth](auth-contract.md), [API](api.md) | Kotlin `CaptureApi` through `DeviceConnection`, plus raw HTTP |
| Memory create, replay, day pages, revisions and deletion | [Memory](memory-contract.md), [Journal](journal-contract.md) | All three gates |
| Media declaration, raw upload, finalize, status and ranged reads in the private store | [Media](media-contract.md) | Raw HTTP, Kotlin `drainMedia`/`MediaFiles`, Chromium players |
| Native text and media outboxes (scope, AUTH pause, terminal failures) | [Client](client-contract.md) | Production `drainQueue` and `drainMedia` over real HTTP, with in-memory stores; SQLite and WorkManager on the emulator |
| Web IndexedDB outbox, service worker and Cache Storage | [Client](client-contract.md) | Inherited Chromium suites plus the SP7.1 phase |
| AI refinement through the provider adapter | [AI](ai-contract.md) | `backend.tests.ai_harness:app`: the real adapter with a scripted in-process transport, so nothing leaves the host |

## Disposable environment

Each gate creates its own temporary directory and loopback ports, and removes only what it created.

- **Backend integration test.** A fresh SQLite database, a media root and a random owner secret, all inside `daymote-sp71-*`. The API runs as a `uvicorn backend.tests.ai_harness:app` subprocess on a free loopback port, with every inherited `DAYMOTE_*` variable removed. It holds three phone credentials (A, B and a replacement) and two capture credentials, each issued separately. Expired and revoked credentials are issued directly into the private database. A second database supplies a foreign owner. The smallest valid media quota is set: 160 MiB total and 80 MiB staging.
- **Browser suite.** It reuses the existing `daymote-browser-*` fixture: preview port 18474, API port 18473 and a headless Chrome profile. For the SP7.1 phase it issues one more phone credential.
- **Kotlin live loopback.** It reuses the `daymote-live-*` fixture on port 18475 with the AI harness module. It now issues an independent phone, a replacement, a revoked and an expired phone credential, a foreign-owner credential, and an unused loopback URL. Gradle receives only the exchange directory.
- **Emulator.** The previously verified read-only `Daymote_SP41` AVD runs on a private ADB server (port 18590) as `emulator-5580`. It has airplane mode on, Wi-Fi off, restricted user networking and `-audio none`.
- **Exclusions.** No production account, real journal content, DropI database or DropI endpoint was used.

## Harness inventory

| Gate | Path | Kind |
| --- | --- | --- |
| Backend cross-client integration (new) | `backend/tests/test_integration.py` | Raw HTTP over real sockets to one API subprocess, discovered by the standard unittest run |
| Kotlin cross-client integration (new) | `android/native/src/test/kotlin/dev/lopix/daymote/nativecapture/CrossClientLiveLoopbackTest.kt` | Production native drains and the shared Kotlin client against the live loopback API. This is JVM code, not a running APK. |
| Kotlin driver (extended) | `tools/kotlin_live_loopback.py` | Issues the SP7.1 credentials and checks the owner's day, receipts and bytes after Gradle |
| Chromium cross-client phase (new) | `web/tests/integration-browser.mjs`, called from `web/tests/browser.mjs` | Real production build UI, with raw-HTTP device fixtures |
| Emulator instrumentation (unchanged) | `android/build/sp41-tools/run_sp42_emulator.ps1` (ignored, SP4/SP5 harness) | Phone 3 and native 6 instrumentation tests |

No new end-to-end platform or dependency was added.

## Scenario matrix

Abbreviations used in the table:
- **Py** is `test_integration.py`, raw HTTP against the API subprocess on real SQLite and the private filesystem.
- **Kt** is `CrossClientLiveLoopbackTest` through the Kotlin live driver: production native code over real HTTP.
- **Web** is the Chromium SP7.1 phase: the production build against the disposable API through the preview proxy.

All three use a real loopback backend.

| Scenario | Client and transport | Expected | Observed |
| --- | --- | --- | --- |
| Web, native dictation, capture-only text and an independent reader on one day | Py: owner session, phone A, capture-only, phone B. Kt: web entry from the driver, phone outbox, capture outbox, phone B. Web: UI capture plus raw phone and capture fixtures | All three records appear once on the capture day in `(captured_at, id)` order, with exact originals | Pass in all three gates. Kt and the driver agree on the 8-record order. Web shows the same order at 1440 and 390 px in Original and Refined. |
| Capture-only isolation | Py, Kt, Web | `403 insufficient_scope` on day, item, revision read and write, delete, media and AI | Pass. Creates and replays return the 3-field receipt only. |
| Lost acknowledgement replayed after edits | Py: phone A replay after a phone B manual revision and an owner AI acceptance. Kt: production `drainQueue` with the first reply dropped after the commit, then a phone B revision. Web: replay after a phone B revision | One record, unchanged `received_at` and `captured_at`, and the replay returns the current head (manual or accepted). A changed payload gives `409`. | Pass. Py version 2 with `owner_acceptance`. Kt and Web version 1 with phone B's revision. The stale manual write replay gave `409 revision_conflict`. |
| Late or offline capture and the journal-zone midnight | Py | A late capture sorts first after a refresh. 23:59:59.999999 Istanbul stays on its day and 00:00 moves to the next day. | Pass |
| Pagination and ranges | Py | `limit=2` pages concatenate to the full day. A cursor reused on another day gives `422 invalid_cursor`. A 3-day range is ordered. A range over 31 days gives `422`. | Pass |
| Expired, revoked, tampered and foreign-owner credentials | Py (raw), Kt (outbox) | `401 unauthorized` with nothing stored. The outbox pauses with AUTH and retains rows, and sends nothing until an explicit retry. | Pass. In Kt, revoked and expired credentials both paused the scope. The replacement credential for the same owner and URL drained the retained row. |
| Changed owner or destination scope | Kt | A foreign owner or another URL gives a different outbox scope whose rows never reach this owner | Pass. The foreign row stopped with AUTH. The unreachable URL stopped with NETWORK. The driver confirmed both are absent (`404`). |
| One bad item does not block unrelated work | Kt: conflicting reuse of the web UUID in the phone outbox. Py: type-mismatched media next to an unrelated upload | The bad item is terminal and visible locally. Later eligible items deliver. | Pass. CONFLICT stayed queued and two later rows were acknowledged. |
| Device-bound pending upload | Py | An active other capture device gets `403 upload_not_authorized`. After revocation of the bound device, an exact replay resumes and finalizes. | Pass |
| Owner session end | Py | After logout (`204`), the old cookie and CSRF give `401` | Pass |
| Real media: declare, upload, finalize, retrieve | Py: phone PNG plus MP4 media-only record, web WAV with note, phone AAC/MP4 recording. Kt: staged PNG, WAV, MP4. Web: phone MP4 media-only and WAV with note | Exact bytes and SHA-256. The private headers are present. Capture-only reads give `403`. | Pass. Byte equality and digests matched for the owner and the independent phone. `no-store`, `nosniff`, sandbox CSP, `CORP same-origin` and `inline` disposition were present. |
| Ranged audio and video | Py, plus inherited Chromium suites | Middle and suffix `206` with an exact `Content-Range`, `HEAD 206` with an empty body, and `416` past the end | Pass |
| Not-ready media not shown as synced | Py, Web | A declared memory is absent from day and item reads, finalize gives `409 media_incomplete`, and an unbound phone status gives `403`. It becomes ready in the transaction storing its last asset. | Pass. In Web, declared-only entries were absent from the day until their bytes were stored. |
| Interrupted transfer | Py | A dropped client stream leaves the asset `failed` and retryable. The next complete upload stores it. | Pass. The recorded failure is `write_failed`, the documented code for a source stream failure. |
| Rejected bytes | Py | A wrong `Content-Type` gives `415`, wrong size and digest give `422`, a signature mismatch gives `415 type_mismatch`, and a reused asset ID gives `409 asset_id_conflict`. An over-limit manifest gives `422 media_limit_exceeded` and an unsupported MIME type gives `422`. | Pass. Each rejected asset stayed retryable or blocked, and unrelated uploads succeeded. |
| Response loss after finalize | Py: repeated finalize and declaration. Kt: video finalized directly, local job still pending, then `drainMedia` | An identical ready receipt, and the job is acknowledged once | Pass |
| Different bytes for a ready asset | Py | `409 asset_conflict` | Pass |
| Failed local staging and recoverable originals | Kt | An unreadable source leaves no staging directory and no job. A rejected upload keeps its staged original. Acknowledged originals are released. | Pass. Only the blocked original remained on disk. |
| Media auth pause and resume | Kt | A revoked credential gives AUTH_PAUSED with no repeat attempt. The replacement credential uploads the same staged original. | Pass |
| Quota | Py: two 79 MiB MP4-signature videos against the 160 MiB quota | A 3 MiB upload gives `507 quota_exceeded`. Text capture and reads still work. After deletion, the same upload succeeds. | Pass |
| Deletion and tombstones | Py, Web | Originals are removed from the media root. Replay gives `409 memory_deleted`, or the generic `memory_id_conflict` for capture-only. Upload, read, revision and refinement give `404`. | Pass. Web dropped the entry after a refresh. |
| Mixed-media journal: manual revision and AI decisions | Py, plus the inherited Chromium AI phases | A rejected proposal leaves Refined unchanged. A concurrent phone edit makes accept give `409`. A fresh proposal on the new head is accepted (`owner_acceptance`, version 2). Media-only gives `422 not_refinable`. | Pass. Originals stayed byte-identical after every step, and the independent phone saw the accepted head. |
| AI failure or disabled does not affect capture or retrieval | Py, plus the inherited Chromium phase | A provider 500 is recorded as `failed` with nothing changed. Disabled gives `503 ai_disabled`. Capture, reads and media still work. | Pass. Exactly 4 scripted provider calls were made. |
| Web revision read by the phone | Web | The owner edits the capture-only record in Refined. Phone B reads the original plus `owner_manual`. | Pass |
| Playback | Web | The video plays and decodes a frame. The audio has metadata with `duration > 0`. | Pass, with Chromium decoding the MP4 frame (`requestVideoFrameCallback`) and the WAV metadata |
| No private Cache Storage entries | Web, plus inherited suites | No `/api/` request in any cache | Pass |
| Native SQLite outbox and WorkManager | Emulator | Instrumentation passes | Phone OK (3 tests), native OK (6 tests) |
| Wear prototype | JVM and build | State and transport tests and APK assembly | Wear 8/8 JVM tests and debug APK built. No Wear AVD is installed. |

## Media decoding

- **Backend gate.** It parsed the fixtures with the standard library as a sanity check. For the PNG it checked chunk CRCs and inflated the IDAT to the exact scanline size. For the WAV it read frames with `wave`. For the MP4 and AAC/MP4 it checked that the top-level `ftyp`, `moov` and `mdat` boxes cover the file. Everything else in this gate is byte retrieval, not codec decoding.
- **Chromium.** It decoded a video frame and audio metadata from the stored originals.
- **Hardware and other browsers.** Physical, Safari, Firefox and installed-browser decoding remain under DQA-003, DQA-004 and DQA-008.

## Defects and corrections

- **Product.** No cross-component defect was found. DTOs, status values, dates, auth scopes, queue acknowledgements and navigation interoperated across Python, Kotlin and the web build. No production source changed in SP7.1.
- **Inherited browser harness race (fixed).** The SP5.3 desktop "Retry photo" step recurred during this run. SP6.3 had recorded it as a timing flake. Cause: the step clicked Refresh and immediately waited for "Photo unavailable." That text could match the card that the pending refresh was about to replace. After the route was lifted, the replacement card loaded the photo, so the Retry button never returned. The step now waits for the entry `GET` before asserting. The check itself is unchanged.
- **Corrected test assumptions, not product changes.**
  - Phone and capture credentials of one owner and URL share an outbox scope by design, so each simulated device uses its own store.
  - A media memory becomes visible when its last asset is stored, before finalize, so the web phase checks visibility between declare and upload.
  - The SP7.1 browser day was moved off the AI phase's day.

## Commands and outcomes

All commands run from the repository root unless noted.

| Command | Outcome |
| --- | --- |
| `.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q` | Exit 0. **122 tests OK**: the 116 inherited tests plus 6 SP7.1 integration tests, about 36 s. |
| `npm.cmd test` (in `web/`) | Exit 0. **24/24 pass.** |
| `npm.cmd run build` (in `web/`) | Exit 0 |
| `npm.cmd run test:browser` (in `web/`) | Exit 0. **35 PASS lines**: the 34 inherited lines plus the SP7.1 phase. Two consecutive full runs passed after the last test change. Earlier runs in this session failed on the inherited retry race (fixed) and on SP7.1 test expectations (corrected, see Defects and corrections). |
| Gradle `:core:test :native:testDebugUnitTest :mobile:testDebugUnitTest :wear:testDebugUnitTest` (all `--rerun`), plus debug and androidTest assembles | Exit 0. Core 18, native 15, mobile 52 and Wear 8 tests, with 0 failures. The 7 skips are the live-only tests, which ran in the next row. |
| `tools\kotlin_live_loopback.py` with `MediaCaptureLiveTest`, `MediaLiveLoopbackTest`, `CrossClientLiveLoopbackTest` and `LiveLoopbackTest` | Exit 0. **7 tests, 0 skipped**, 6 driver PASS lines including the SP7.1 owner check. |
| Emulator harness, instrumentation only (the SP5 selection) | Phone `OK (3 tests)`, native `OK (6 tests)`. The emulator and its private ADB server shut down. |

The Kotlin and emulator environment variables and the full commands are in [Runtime](runtime.md).

## Artifacts

These screenshots are ignored and were not committed. They were inspected.

- `web/build/sp7.1/cross-client-refined-desktop.png`: Refined at 1440 px. The independent phone revision and the web-refined watch text are labelled Manual revision · Version 1. The web original keeps its spacing. A decoded red MP4 frame and a WAV player are shown.
- `web/build/sp7.1/cross-client-original-mobile.png`: Original at 390 px, with the same order and the original transcript.

Cosmetic observations, not defects and not deferred QA:
- the sub-second WAV shows `0:00 / 0:00` in the native control, although its duration is above zero;
- at 390 px the "Original Timeline" view toggle wraps onto two lines.

Both are for final visual polish.

## Not run, and why

- **Physical devices.** No physical phone, watch, iPhone or installed PWA was used. Per plan, they are deferred to final QA.
- **Wear emulator.** No Wear AVD is installed, so Wear evidence is JVM tests plus the APK build (DQA-001).
- **Emulator media smokes.** The SP4.2 and SP4.3 media smokes were not re-run, which matches SP5 and SP6. The emulator gate ran the instrumentation set only, because SP7.1 changed no native production code.
- **Other browsers.** Playwright Firefox and WebKit binaries are unavailable (DQA-003, DQA-004).
- **Live AI provider.** No live AI provider or key was used (DQA-013, DQA-014).
- **Hosted environment.** There is no hosted TLS, proxy, supervisor or restore drill (DQA-005, DQA-007).

## Open platform behavior

- **DQA-016 (new).** The cross-client scenario on real devices and networks against the approved hosted origin.
- **Inherited gates.**
  - Physical behavior: DQA-001 (Watch8), DQA-002, DQA-010, DQA-011 and DQA-012 (Android phone).
  - Browsers: DQA-003 (iPhone, Safari and PWA) and DQA-004 (installed desktop PWA).
  - Hosting and releases: DQA-005 (hosted TLS), DQA-006 (signing), DQA-007 (restore).
  - Media and storage: DQA-008 (codecs), DQA-009 (OS scheduling and storage).
  - AI: DQA-013, DQA-014 and DQA-015.

## Next-step readiness

SP7.2 (Reliability & Security) can start after the owner's review and commit.
- **Gate set.** The new integration test is part of the standard backend run. The browser and Kotlin live gates include the SP7.1 phases.
- **Carried forward.** The SP6 handoff's SP7.2 review items still apply: AI route authorization, CSRF and Origin, rate and size bounds, lease interruption, log redaction, `no-store`, worker cache exclusion, and the absence of the harness from production entry points.
