# Daymote SP2.3 handoff for Claude Code

This handoff transfers the reviewed baseline and the current SP2.3 working tree to the incoming Claude Code Opus session. SP2.4 is the next authorized development step after owner review and commit. Its official SP2 phase handoff is a separate deliverable within SP2.4.

## 1. Product and development context

Daymote is a single-owner private journal for capturing a thought or moment with minimal friction. The product principle is capture first and organize later. V1 brings text, dictation, photos, audio and video into a private journal, preserves originals, and adds deliberate manual or AI-assisted editing later in the plan. Responsive web and Android phone are the core clients. Wear OS is a standalone dictation and queued-delivery prototype. Raw watch audio, Tiles, complications and smart glasses are outside V1. iPhone PWA and the optional Shortcut have finalization gates. Branding polish and physical acceptance come after the implementation sequence.

Daymote imported an engineering baseline from `LOPIXdev/dropI` SF.4 at `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb`, tree `c68541c8c8a0e52ac0a520aad24853a0e2ec1cd7`. The project has its own app IDs, origin, credentials, databases, local queues and signing identity. DropI is read-only provenance. Keep earlier audits and historical protocols separate from current contracts. [Source import](../foundation-import.md) · [Historical references](../reference/dropi/README.md)

The stack uses Python and FastAPI with SQLite metadata, React and TypeScript with a Vite PWA, and Kotlin with Compose, OkHttp, WorkManager and Android Keystore. The plan places original media on a private filesystem in SP3. The [mission note](../../plan/mission/what-is-DAYMOTE.md), [product vision](../../plan/mission/DAYMOTE_MASTER_V2.md), [foundation audit](../../plan/dropI-tech-reports/codex-DROP_I_TECHNICAL_FOUNDATION_AUDIT_FOR_DAYMOTE.md) and [DropI technical handoff](../../plan/dropI-tech-reports/DayMote-DropI-Technical-Foundation-Handoff.md) provide context. Follow the approved master plan for current scope.

The Master Development Plan has seven SP families and 25 development steps. [Part 1](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_1.md) covers SP1 foundation, SP2 memory core and SP3 media infrastructure. [Part 2](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_2.md) covers SP4 Android and Wear and SP5 responsive web. [Part 3](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_3.md) covers SP6 AI and journal editing and SP7 integration/security and RC0 with manual QA pending. Phase handoffs are part of their final step.

## 2. Completed development history

| Step | Local commit evidence | Outcome |
| --- | --- | --- |
| SP1.1 | `57973807baa9037866ac027238376ffa3b2e322e` | Imported 82 selected files from 90 verified pinned source files. Excluded predecessor data, credentials, app state, build outputs and release material. |
| SP1.2 | `cdaf1a59f2fd4dab12ebc1612ea55c301ad569bf` | Isolated environment and storage namespaces, Android app IDs, developer ports, PWA state and placeholder product identity. |
| SP1.3 | `b061034c830fdcafea534d66ab2ee41ffe8f3bf0` | Verified the isolated baseline. 51 tests passed across backend, web, JVM and native instrumentation, plus Chromium and build/manifest checks. |
| SP2.1 | `bb74ba54f2b1aa30491bc749c185b72f15c14def` | Stable owner ID, browser sessions and independent scoped device credentials. Pending identities follow owner and destination through rotation. 22 backend, 6 web, 33 JVM and 3 offline phone emulator tests passed, plus build and Chromium checks. |
| SP2.1.1 | `b7fee5c6d9b9814c017ba87b40403737a2d021c6` | Strengthened credential security evidence. Verified cryptographic token issuance, digest-only server storage, constant-time checks, redacted output and separate Wear/Shortcut replay and conflict isolation. Backend suite remained 22 tests. |
| SP2.2 | `ee7147c7b690e668855136cf010c6752bb1c4182` | Added schema v3, immutable originals and revisions, scoped tombstones, attachment manifests, journal-zone queries and checked metadata restore. 42 backend and 6 web tests passed, plus web build and Chromium bridge checks. |
| SP2.3 | Current unstaged working tree | Canonical Memory API, atomic v4 legacy import and gated loopback projection onto one store. Final backend suite ran 53 tests. Suggested status is PASS — DEFERRED QA. |

All rows through SP2.2 are committed baseline work. SP2.3 awaits independent review and the owner commit. See the existing [SP1 handoff](SP1_HANDOFF.md) for detailed historical evidence.

## 3. Current architecture and source map

| Surface | Entry points and contracts |
| --- | --- |
| API and runtime | [backend/main.py](../../backend/main.py) configures startup, liveness, auth routes, redaction and no-store. [backend/run.py](../../backend/run.py) launches the loopback API or explicitly disposable scoped LAN debug. [backend/memory_api.py](../../backend/memory_api.py) defines canonical routes, response DTOs and signed cursors. |
| Access | [backend/auth.py](../../backend/auth.py) defines `Settings`, session/CSRF enforcement, `Principal`, `Permission` and `require_access`. [backend/admin.py](../../backend/admin.py) handles local device issue, list and revoke. Sessions are opaque and expiring. Device tokens have 256 random bits and are persisted only as domain-separated HMAC-SHA-256 digests. The raw credential is returned through explicit provisioning. |
| Storage | [backend/storage.py](../../backend/storage.py) owns SQLite connections, schema v4, migration entry and authentication persistence. [backend/memory_schema.py](../../backend/memory_schema.py) defines the core tables and constraints. [backend/memory.py](../../backend/memory.py) validates manifests, revision inputs and capture and journal time. [backend/memory_storage.py](../../backend/memory_storage.py) owns creation fingerprints, pages, append-only revisions, readiness and tombstones. [backend/legacy_storage.py](../../backend/legacy_storage.py) implements one-way import and the optional projection. [backup](../../backend/backup.py) validates SQLite integrity and foreign keys after copying. |
| Web | [api.ts](../../web/src/api.ts) handles same-origin requests, CSRF and auth recovery. [records.ts](../../web/src/records.ts) still binds the capture wire contract. [session.ts](../../web/src/session.ts), [queue.ts](../../web/src/queue.ts) and [useQueue.ts](../../web/src/useQueue.ts) manage owner/origin-scoped IndexedDB pending rows and acknowledgements. [Workspace.tsx](../../web/src/Workspace.tsx) coordinates capture and inbox state. The service worker caches the public shell. |
| Android core and native | [Capture.kt](../../android/core/src/main/kotlin/dev/lopix/daymote/core/Capture.kt) and [CaptureApi.kt](../../android/core/src/main/kotlin/dev/lopix/daymote/core/CaptureApi.kt) hold the legacy DTOs, bearer transport, enrollment probe and receipt checks. `:native` provides `DeviceConnection`, `KeystoreConnectionStore`, `SqliteQueue`, `drainQueue`, `NativeRuntime` and `DropSyncWorker`. Start with [ConnectionStore.kt](../../android/native/src/main/kotlin/dev/lopix/daymote/nativecapture/ConnectionStore.kt), [NativeRuntime.kt](../../android/native/src/main/kotlin/dev/lopix/daymote/nativecapture/NativeRuntime.kt) and [QueueDrain.kt](../../android/native/src/main/kotlin/dev/lopix/daymote/nativecapture/QueueDrain.kt). |
| Android apps | [MobileWorkspace.kt](../../android/mobile/src/main/kotlin/dev/lopix/daymote/mobile/MobileWorkspace.kt) coordinates phone capture, speech and inbox. [WatchWorkspace.kt](../../android/wear/src/main/kotlin/dev/lopix/daymote/wear/WatchWorkspace.kt) coordinates standalone capture, review and pending states. App IDs are `dev.lopix.daymote.mobile` and `dev.lopix.daymote.wear`. |

Schema v4 has a single owner and one authoritative memory store. SQLite foreign keys bind assets and revisions to the owner and parent. V2 and v3 upgrade in one transaction. Explicit `migrate-sp1` remains required for verified synthetic v1 fixtures. The cutover preserves IDs, receipt times, originals and tombstones and imports historical reviewed text as a revision. Legacy hashes survive in `legacy_capture_replays` for exact bridge replays. Legacy content tables are retired. Unknown layouts and canonical/legacy ID collisions fail safely. Memory originals, exact accepted dictation segments and the initial note remain separate from the accepted revision. The metadata-only manifest preserves original audio references separately from transcripts, and pending rows are hidden from normal reads. [Memory contract](../memory-contract.md)

Use `POST /api/v1/memories`, `GET /api/v1/memories` with `day` or an inclusive range, `GET /api/v1/memories/{id}`, `POST /api/v1/memories/{id}/revisions`, `GET /api/v1/memories/{id}/revisions/{revision_id}` and owner-only `DELETE /api/v1/memories/{id}`. Owner and phone read and edit. Capture-only Wear and Shortcut credentials receive exactly `id`, `captured_at` and `received_at` and a generic conflict for rejected IDs. Exact replay preserves the first receipt. Bounded pages use the selected journal zone and order by UTC capture time then UUID. Manual revisions require `expected_version`. Typed attachment-bearing POSTs return `422 media_upload_unavailable` until SP3. `/health` is public liveness. `/api/v1/auth/device` remains the native enrollment probe. [API](../api.md) · [Authentication](../auth-contract.md)

The bridge is off by default, loopback HTTP only when explicitly enabled, and scheduled for removal in SP2.4. Web, Android phone, Wear and any Shortcut using the inherited capture payload require migration. The bridge and canonical API currently read and write the same memory and tombstone tables.

## 4. Development environment and verification

Observed on this checkout were Python 3.12.10, SQLite 3.49.1, FastAPI 0.165.0, Uvicorn 0.54.0, HTTPX2 2.16.2 and tzdata 2026.6. Web used Node 26.13.1, npm 11.20.0, React and React DOM 19.3.1, TypeScript 5.9.3, Vite 8.4.0, Playwright Core 1.62.1 and Chrome 158.0.8127.89. Android pins Gradle 8.13, AGP 8.13.2, Kotlin 2.2.21 and SDK 35. The local Microsoft JDK is 17.0.21.1+2 and an API 37 phone image is installed. The version catalog and lockfiles govern exact dependencies.

Run from the repository root. Existing local dependencies can be reused. Configure only synthetic Daymote environment values as described in the [runtime guide](../runtime.md). The disposable browser harness chooses its own temporary database and enables the bridge. Local API, development web and preview ports are 18470, 18471 and 18472. Browser-test defaults are 18473 and 18474.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
.\.venv\Scripts\python.exe -m pip check
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
```

SP2.3 verification ran the last five checks above. All exited 0. The 53 backend tests comprise 23 inherited API/auth checks, 10 canonical HTTP integration tests and 20 storage tests. Canonical HTTP checks use FastAPI's in-process client and real temporary SQLite. Lost reply is simulated by discarding the first response before replay. The web suite ran six unit tests and a production build. Headless Chromium ran six scenario groups against live loopback HTTP and SQLite through the gated bridge, including a deliberately dropped reply. The LAN binding test uses a mock. An early suite run found the framework's oversized-body response bypassed user middleware and a media projection test still expected pending asset states after promotion. Both were corrected and the final complete suite passed.

For Android, use the installed JDK 17, SDK 35 and cached Gradle 8.13 distribution. Set `JAVA_HOME` and `ANDROID_HOME` for the process. The prior workspace used local writable Java/Gradle verification directories and a shared read-only dependency cache. Run within `android`.

```powershell
.\gradlew.bat --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun
.\gradlew.bat --offline --no-daemon :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest
```

For instrumentation, first launch a disposable headless phone AVD on a private ADB server, verify the AVD name, API level, ABI, emulator property, offline guest state and sole intended target. The prior verified example used port 18590 and serial `emulator-5580`. Substitute the verified isolated target for the next run. From the root, with `$adb` set to the SDK ADB executable, use these commands.

```powershell
& $adb -P 18590 devices -l
& $adb -P 18590 -s emulator-5580 emu avd name
& $adb -P 18590 -s emulator-5580 shell getprop ro.kernel.qemu
& $adb -P 18590 -s emulator-5580 shell settings get global airplane_mode_on
& $adb -P 18590 -s emulator-5580 install -t android/native/build/outputs/apk/androidTest/debug/native-debug-androidTest.apk
& $adb -P 18590 -s emulator-5580 shell am instrument -w -r dev.lopix.daymote.nativecapture.test/androidx.test.runner.AndroidJUnitRunner
```

SP2.3 has no Kotlin code changes, so native JVM, APK and emulator evidence is inherited from SP2.1 and SP1.3. SP2.1 JVM tests use mocks including MockWebServer. Its three connected tests ran on an offline API 37 x86_64 phone emulator and covered Keystore rotation, scoped SQLite persistence and WorkManager retry replacement. Earlier runs had Windows sandbox loopback restrictions, an emulator startup/offline verification retry and a wrapper output-check issue. Final isolated runs succeeded. Windows Python needed the pinned tzdata fallback introduced in SP2.2. No Wear OS image was installed. The physical Watch8, mobile and installed PWA paths are unverified.

## 5. Repository and working tree state

- Repository is [LOPIXdev/daymote](https://github.com/LOPIXdev/daymote), with local workspace `C:\lopix\daymote` on `main` and configured fetch/push remote `https://github.com/LOPIXdev/daymote.git`.
- Pre-step and current HEAD is `ee7147c7b690e668855136cf010c6752bb1c4182`. The pre-step tree was clean. The existing tracking ref comparison `git rev-list --left-right --count HEAD...origin/main` returned `0 0`. This describes local refs at inspection time.
- Modified files are `.env.example`, `backend/main.py`, `backend/memory.py`, `backend/memory_storage.py`, `backend/run.py`, `backend/storage.py`, `backend/tests/test_api.py`, `backend/tests/test_memory_storage.py`, `docs/DEFERRED_QA_REGISTER.md`, `docs/auth-contract.md`, `docs/memory-contract.md`, `docs/runtime.md` and `web/tests/browser.mjs`.
- Added files are `backend/legacy_storage.py`, `backend/memory_api.py`, `backend/tests/test_memory_api.py`, `backend/time_values.py`, `docs/api.md` and this handoff. All 19 changes are unstaged. `git diff --cached --quiet` and `git -c core.safecrlf=false diff --check` exit 0. SP2.3 has no commit SHA at handoff.

## 6. Engineering invariants and working rules

Read [AGENTS.md](../../AGENTS.md), the active plan and current contracts before editing. Work only on the authorized step in Daymote. Preserve pre-existing changes. Use English for application, code and technical documents. Keep DropI and its identities, origins, credentials, databases, pending queues and signing material separate.

Preserve exact originals, immutable accepted dictation segments, stable client UUIDs and distinct UTC capture and receipt times. Derive owner from the authenticated principal. Bind local queues to owner and destination across credential changes. Validate receipts before acknowledging local writes. A failed, revoked, offline, ambiguous or redirected request leaves recoverable local state. Keep one authoritative store, make retries idempotent, keep tombstones scoped and prevent stale creates from resurrecting deletes. Keep private content and tokens out of logs and public shell caches.

Development uses isolated automated tests, headless browsers and explicitly verified safe emulators. Physical device, manual browser and interactive UX checks wait until after SP7.3. The owner reviews and manually commits each step. Staging, commits, pushes, tags, deployments and external resource creation require owner authority. Report exact commands, counts, interpreted failures, skipped checks and final diff. Use PASS for complete automatic acceptance, PASS — DEFERRED QA for complete automatic acceptance with recorded finalization limits, HOLD for a missing essential dependency or evidence, and FAIL for a violated required gate. Resolve automated failures and known data-loss or security blockers before moving on.

## 7. Known risks and deferred QA

The [deferred QA register](../DEFERRED_QA_REGISTER.md) is authoritative for DQA-001–007. Physical Wear capture/delivery, phone speech and clipboard, iOS and installed PWA, public TLS, release signing and hosted restore remain finalization checks. The SP2.3 verification found no outstanding automated acceptance blocker. Source and asset redistribution terms remain a release concern documented in the provenance record.

Client cutover and verified handling of existing pending bridge rows are required SP2.4 work. Some bridge rows may have been accepted before an acknowledgement was lost. The legacy hash remains usable while the test bridge is explicitly enabled. A canonical payload may have a different initial fingerprint, particularly for an imported capture whose initial reviewed text is no longer recoverable. Resolve those rows with an explicit isolated recovery or reset policy and retain recoverable originals. A schema v3 identity collision fails before mutation and needs fixture reconciliation. SP3 owns actual bytes, uploader authorization, durable promotion/recovery and file deletion alongside tombstones.

## 8. Next step — SP2.4 Core Integration

Start after the owner-approved SP2.3 commit. Compare its parent and path inventory with this handoff, read the [SP2.4 prompt and acceptance criteria](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_1.md#sp24--core-integration) and rerun the relevant gates on synthetic fixtures. Port web `records.ts`, queue acknowledgement/error handling and the workspace to the Memory API. Port Kotlin `CaptureApi`, DTOs, `NativeRuntime`, `drainQueue`, phone and Wear call sites. Keep the existing destination enrollment probe and scoped Keystore/browser identity. Map capture method and source explicitly, preserve accepted dictation segments and use `initial_review` for pre-submit reviewed content. Verify exact receipt ID and UTC capture/receipt fields. Update terminal replay conflicts and version checks without treating a rejected or uncertain request as synced.

Build the minimal real web text capture/day timeline plus compilable text/dictation native shells. Exercise web writes and an independent authorized client against real loopback where feasible. Exercise capture-only create and route denials. Preserve speech lifecycle, bounded Inbox retry, clipboard fidelity and WorkManager retry-replacement behavior. Reconcile legacy queued rows before removing `/captures`, its flag and replay sidecar. Preserve UUIDs, originals, versions, display text, first receipts and tombstones during the cutover. Rerun the backend, web build and browser suite, Kotlin JVM tests, debug builds and safe emulator checks as applicable. Produce the official `docs/handoffs/SP2_HANDOFF.md` and update the QA register before SP3.

SP3 adds private media storage, transfer, retrieval and integrity. SP4 builds Android capture and the Wear prototype. SP5 builds responsive web capture and media flows. SP6 adds reviewable AI and journal revisions. SP7 covers cross-client regression, security and RC0. Follow each step's current prompt.
