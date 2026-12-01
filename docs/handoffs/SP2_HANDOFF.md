# SP2 handoff — Daymote memory core

Verified on 2026-12-01. **SP2.4 suggested status — PASS — DEFERRED QA.** SP2 is ready for SP3.1 after owner review and commit of the SP2.4 working tree. This is a phase record, not a release certificate. Physical, installed and hosted checks remain open in the [deferred QA register](../DEFERRED_QA_REGISTER.md).

## Phase outcomes

| Step | Commit | Outcome |
| --- | --- | --- |
| SP2.1 Authentication & access | `bb74ba54f2b1aa30491bc749c185b72f15c14def` | Stable random owner ID, opaque expiring browser sessions with CSRF and exact origin, independent revocable `phone` and `capture` device credentials stored as HMAC digests. Queues bound to owner and destination. |
| SP2.1.1 Capture scope security tests | `b7fee5c6d9b9814c017ba87b40403737a2d021c6` | Credential issuance, digest-only storage, constant-time checks, redaction and capture-only replay isolation evidence. |
| SP2.2 Memory & revision model | `ee7147c7b690e668855136cf010c6752bb1c4182` | Schema v3, immutable originals, append-only revisions with expected versions, scoped tombstones, metadata-only attachment manifests, journal-zone day queries, checked backup restore. |
| SP2.3 Memory API & access checks | `bcd78a66d97bc38e9544e86155b26349c99f12fc` | Canonical `/api/v1/memories` routes and DTOs, schema v4 legacy import, a gated loopback `/captures` projection. Implemented by Codex; handed over in [SP2_3_CODEX_TO_CLAUDE_HANDOFF.md](SP2_3_CODEX_TO_CLAUDE_HANDOFF.md). |
| SP2.4 Core integration | Uncommitted working tree on `bcd78a6` | Web, phone and Wear clients on the canonical API; `/captures`, its flag and replay sidecar retired (schema v5); queue migration with quarantine; minimal web text capture and day timeline; live cross-client loopback evidence. |

The SP2.3 commit was checked against its handoff: parent `ee7147c`, and the 19 changed paths match the handoff inventory exactly. The pre-SP2.4 suite reproduced 53 passing backend tests at `bcd78a6`.

## Provenance and repository state

Daymote derives from `LOPIXdev/dropI` SF.4 `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` ([provenance](../foundation-import.md)). SP2.4 did not read or touch DropI, its data or credentials. All tests used temporary databases, generated synthetic secrets and synthetic content.

- Repository `C:\lopix\daymote`, branch `main`, remote `https://github.com/LOPIXdev/daymote.git`.
- Pre-commit HEAD: `bcd78a66d97bc38e9544e86155b26349c99f12fc`. The tracking ref `origin/main` pointed at the same commit when inspected; no fetch was performed, so remote synchronization was not independently re-verified.
- The tree was clean before SP2.4. Nothing was staged, committed or pushed. The future SP2.4 commit SHA is unknown.

Changed files (working tree, unstaged):

- Backend: `backend/main.py`, `backend/storage.py`, `backend/legacy_storage.py`, `backend/memory_schema.py`, `backend/run.py`, `.env.example`; tests `backend/tests/test_api.py`, `test_memory_api.py`, `test_memory_storage.py`.
- Web: `web/src/{App,Composer,SignIn,Workspace}.tsx`, `web/src/{api,queue,records,useQueue}.ts`, `web/src/style.css`; added `web/src/{memories,day}.ts`, `web/src/Timeline.tsx`; removed `web/src/captures.ts`, `web/src/Inbox.tsx`; tests `web/tests/records.test.mjs`, `web/tests/browser.mjs`.
- Android: added `core/.../Memory.kt`, `core/.../LegacyCapture.kt`, tests `LegacyCaptureTest.kt`, `LiveLoopbackTest.kt`; removed `core/.../Capture.kt`; modified `CaptureApi.kt`, `CaptureApiTest.kt`, native `Outbox.kt`, `QueueDrain.kt`, `SqliteQueue.kt`, `NativeRuntime.kt`, `FakeOutbox.kt`, `QueueDrainTest.kt`, `SqliteQueueTest.kt`, mobile `CaptureState.kt`, `MobileWorkspace.kt`, `InboxPane.kt`, `DaymoteApp.kt`, `MobileWorkspaceTest.kt`, Wear `WatchWorkspace.kt`, `WatchApp.kt`, `MainActivity.kt`, `WatchWorkspaceTest.kt`.
- Docs and tools: added `docs/client-contract.md`, `docs/contracts/legacy-queue-conversion.json`, `tools/kotlin_live_loopback.py`, this handoff; modified `docs/api.md`, `docs/auth-contract.md`, `docs/memory-contract.md`, `docs/runtime.md`, `docs/DEFERRED_QA_REGISTER.md`.

## Implemented architecture

| Area | Source and symbols |
| --- | --- |
| HTTP | `backend/main.py` (`DaymoteApp`, auth routes, redaction, no-store). `backend/memory_api.py` (`create_memory`, `list_memories`, `read_memory`, `read_revision`, `write_revision`, `delete_memory`, `CaptureReceipt`, `MemoryResponse`, signed cursors). No `/captures` route exists. |
| Access | `backend/auth.py` (`Settings`, `require_access`, `Permission`, `DEVICE_PERMISSIONS`, `verify_device`). `backend/admin.py` for local device issue, list and revoke. |
| Storage | `backend/storage.py` (`SCHEMA_VERSION = 5`, `CORE_TABLES`, v4→v5 sidecar drop, v1–v3 imports). `backend/memory_storage.py` (`MemoryStore`, `initial_payload`, `mark_asset_ready`, `write_revision`, `list_range`). `backend/legacy_storage.py` (`legacy_memory`, `migrate_legacy_captures`) now only imports retained rows. |
| Web | `memories.ts` (types, `textMemory`, `legacyToMemory`, `journalDay`), `records.ts` (`createMemory`, `listDay`, `reviseMemory`, `readRevision`, `deleteMemory`), `queue.ts` (IndexedDB v2, `quarantine`, `terminalReason`), `useQueue.ts`, `day.ts` (`dayItems`), `Timeline.tsx`, `Workspace.tsx` (day navigation and date picker). |
| Kotlin core | `Memory.kt` (`CaptureDraft.text/dictation`, `MemoryCreate`, `CaptureReceipt`, `MemoryRecord.acknowledges`, `RevisionRecord`, `MemoryPage`), `CaptureApi.kt` (`create`, `listDay`, `get`, `revise`, `getRevision`, `verifyEnrollment`), `LegacyCapture.kt` (`legacyCaptureToMemory`). |
| Native | `SqliteQueue` v2 (`onUpgrade`, `quarantined`, `discardQuarantined`), `drainQueue`, `QueueFailure`, `NativeRuntime`, `KeystoreConnectionStore`, `DeviceConnection.scope`. |
| Apps | Phone `CaptureEditor` keeps accepted `segments`; `MobileWorkspace.refreshInbox` reads today's journal day; `saveEdit` uses revisions with retry-safe IDs. Wear `WatchReview.payload` sends text or one-segment dictation. |

Key invariants: one authoritative SQLite memory store; originals, accepted segments and the initial note are immutable and separate from revisions; the owner always comes from the principal; client UUID and capture instant never change; a pending row is removed only after an exact acknowledgement; tombstones block replays; capture-only devices get receipts and generic conflicts only.

## Contracts, configuration and commands

Contracts: [API](../api.md), [client](../client-contract.md), [storage](../memory-contract.md), [authentication](../auth-contract.md), [runtime](../runtime.md). Configuration is unchanged except that `DAYMOTE_ENABLE_CAPTURE_BRIDGE` is retired and ignored. Ports: API 18470, Vite 18471, preview 18472, browser-test API/preview 18473/18474, Kotlin live loopback 18475.

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py .\android\gradlew.bat -p android :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
```

Android (JDK 17 in `JAVA_HOME`, SDK 35 in `ANDROID_HOME`; SP2.4 used the workspace-local JDK, an isolated `GRADLE_USER_HOME`, the shared cache as `GRADLE_RO_DEP_CACHE`, `--offline --no-daemon`):

```powershell
.\gradlew.bat :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun
.\gradlew.bat :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest
```

## Executed verification

| Check | Result |
| --- | --- |
| Backend unittest | Exit 0, **54** tests. 24 API/auth tests ported from `/captures` to `/memories` (plus a retired-route test with the old flag set), 9 canonical API tests (two bridge tests replaced by one fixture-driven legacy replay test), 21 storage tests (v2 import reworked, new v4→v5 test). In-process FastAPI client with real temporary SQLite. |
| Web unit | Exit 0, **11** tests: acknowledgement checks, dictation segments, shared legacy fixture, cursor paging, revision lost reply and conflict, terminal classification, Istanbul/UTC day grouping, login, session scope. Mocked `fetch`. |
| Web build | Exit 0: `tsc --noEmit`, Vite production build, service worker. |
| Chromium | Exit 0, **7** scenario groups against live loopback HTTP, a real uvicorn API and SQLite: seeded pre-SP2.4 IndexedDB queue upgraded once (bridge-accepted replay kept its first receipt, fresh row delivered, reviewed import conflict shown and discarded, malformed row quarantined then removed, foreign-owner row never sent); revision with a dropped reply confirmed by read-back; offline reload and dropped create acknowledgement with one record; 503 retention, auth loss, owner isolation and same-owner replay after rotation; phone bearer reading the web entry; capture-only creates visible in the owner's day without read access; accepted segments; stale revision from another client; long multilingual clipboard; replay after edit; tombstone; terminal conflict. |
| Kotlin JVM | Exit 0, **35** executed: core 9 (`CaptureApiTest` 7, `LegacyCaptureTest` 2), native 7, mobile 14, Wear 5. MockWebServer and fakes. `LiveLoopbackTest` skips in unit runs by design. |
| Kotlin live loopback | Exit 0, `LiveLoopbackTest` executed (not skipped) through `tools/kotlin_live_loopback.py` against a disposable uvicorn API over real HTTP: phone read the owner-session entry exactly, capture-only dictation with segments and idempotent receipt, 403 on all capture reads, phone revision and stale `revision_conflict`; the driver then verified the writes in the owner's day view. |
| Android builds | Exit 0: both debug APKs, both release merged manifests, native instrumentation APK. |
| Emulator | **4/4** instrumentation tests passed on emulator `Medium_Phone_API_37.0`, API 37 x86_64, started `-read-only -no-window -no-snapshot` on private ADB port 18590 as `emulator-5580`, sole target, airplane mode verified on. Included the real SQLite v1→v2 queue upgrade with quarantine, scope isolation, durability and SF.3 manual retry replacement. Emulator and ADB server were stopped afterwards. |

Failures during the step: a storage test asserted schema version 4 and was updated to 5 for the intentional bump; one Chromium locator matched entry text that disappears in edit mode and was changed to the entry's `data-id`. Both reran green. One attempted `git rm --cached` was refused by the session's permission policy and had no effect; files were removed from the working tree only.

Not run: `pip check` and dependency installs (no dependency changes), APK signature and badging inspection (manifests and signing configuration unchanged), Wear instrumentation (no Wear OS image installed), any physical device, installed PWA or hosted environment.

## Deferred QA, decisions and limits

DQA-001–007 remain open; SP2.4 added no new ID and extended DQA-001–006 with client-specific finalization checks. Remaining uncertainty is physical speech and segment behavior on phone and watch, installed PWA and iPhone storage, same-lineage native upgrade from an SP2.3 build, public TLS and hosted restore.

Decisions and known limitations:

- Clients send UTC capture time only, without `capture_zone` or `capture_offset_minutes`, to avoid permanent rejection of unknown zone names. Decide in SP4/SP5.
- Client text limits stay at 10,000 code points; the server allows 40,000. Dictation is capped at 40 segments on the phone.
- The phone shell computes "today" in `Europe/Istanbul`; the web uses the zone the server reports. Align the phone with the server zone in SP4.
- Legacy rows imported by the v4 migration with reviewed text cannot replay and surface as conflicts for explicit discard; their server copy already contains the original and the reviewed revision.
- Native quarantined rows have a tested API but no UI.
- The web timeline is a minimal day view: no range view, revision history or search. Mobile and Wear remain shells.

## SP3 entry conditions

SP3.1 may start after the owner commits SP2.4 and confirms the commit's parent is `bcd78a6` with the paths listed above. Rerun the backend suite and read the media sections of the API and storage contracts.

Attachment metadata already enforced (`backend/memory.py` `AssetManifest`, `backend/memory_schema.py` `memory_assets`):

- Per asset: client UUID `id` (unique per owner among live assets), `kind` in `image|audio|video`, `display_filename` (1–255, no path components), `mime_type` from the per-kind allowlist, positive `size_bytes`, lowercase `sha256`, optional `media_timestamp` (claimed metadata only), server-generated opaque `storage_key`, `original_audio` flag (at most one), `state` `pending|ready`. At most eight assets per memory. `original_audio_asset_id` must reference an audio asset in the same memory and is required for `audio_recording`.
- A memory with any asset starts `pending` and is excluded from day lists and item reads. `MemoryStore.mark_asset_ready(owner, memory, asset, verified_size, verified_sha256)` checks the declared size and digest and promotes the memory when the last asset is ready, in one transaction. Deleting a memory cascades asset rows and records an ID tombstone; file bytes need SP3 cleanup.

Pending-state design to implement:

- Server: remove the `if body.assets: raise HTTPException(422, "media_upload_unavailable")` guard in `memory_api.create_memory` only together with authorized upload and finalize handlers. A manifest create returns `201`, an identical replay `200`, with `id`, `captured_at`, `received_at`, `state: "pending"` and the declared asset IDs and states. Bind uploads to owner, memory, asset and the uploading principal. Never treat a filename, asset ID or storage key as authority.
- Clients: the queues store only the JSON payload today. SP3/SP4/SP5 need a separate local byte store keyed by owner scope and asset ID, a two-phase pending row (manifest acknowledged, bytes pending, finalized), and an acknowledgement rule that accepts `state: "pending"` only for asset-bearing payloads. Today `createMemory` and `MemoryRecord.acknowledges` require `ready`, and `422 media_upload_unavailable` is classified as terminal; both must change in the same step that enables uploads.

Open decisions for SP3: storage root and quota configuration, lifecycle states beyond `pending|ready` (staging, failed, deleting), crash reconciliation between SQLite and files, per-device upload authority for capture-only clients, and file deletion ordering relative to tombstones.
