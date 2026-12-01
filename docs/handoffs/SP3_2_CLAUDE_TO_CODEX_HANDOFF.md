# Daymote SP3.2 handoff for Codex

This transition note hands Daymote from the Claude Code sessions (SP2.4–SP3.2) to a fresh OpenAI Codex session for **SP3.3 — Durable Media Transfer**. It does not replace the official SP3 phase handoff that SP3.4 must produce. Current contracts in `docs/` and the master plan are authoritative; this note points into them.

## 1. Product, scope and working method

Daymote is a single-owner private journal: capture a thought or moment with minimal friction, organize later. V1 brings text, dictation, photos, audio and video into one private archive, preserves originals exactly, and adds deliberate manual or AI-assisted journal editing later. Responsive web and Android phone are the core clients. Wear OS is a standalone dictation and queued-delivery prototype. Raw watch audio, Tiles, complications and smart glasses are outside V1. iPhone PWA and the optional Shortcut have finalization gates. Context: [mission](../../plan/mission/what-is-DAYMOTE.md), [product vision](../../plan/mission/DAYMOTE_MASTER_V2.md).

Stack: Python 3.12 with FastAPI, SQLite metadata and a private filesystem media root; React 19 and TypeScript with a Vite PWA; Kotlin with Compose, OkHttp, WorkManager and Android Keystore (modules `:core`, `:native`, `:mobile`, `:wear`). Daymote imported a source baseline from `LOPIXdev/dropI` SF.4 `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb`; DropI is read-only provenance and shares no credentials, data, origins or signing identity ([provenance](../foundation-import.md)).

Method, unchanged: follow [AGENTS.md](../../AGENTS.md) and the master plan ([Part 1](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_1.md): SP1–SP3, [Part 2](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_2.md): SP4–SP5, [Part 3](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_3.md): SP6–SP7). Implement only the assigned step. English code, UI and docs. Agents never stage, commit, push, tag, deploy or create external resources; an independent ChatGPT review evaluates each report and the owner commits manually. Verification is proportionate and automated: synthetic fixtures, temporary SQLite and filesystem, headless Chromium, and only explicitly safe emulators. Owner manual QA checkpoints are after SP2.4 (done), SP4.4 and SP5.4, with comprehensive final QA after SP7.3; implementation steps need no other manual testing. Physical and hosted limits go in [the deferred QA register](../DEFERRED_QA_REGISTER.md); automated failures and security or data-loss blockers are never deferred. Report with PASS, PASS — DEFERRED QA, HOLD or FAIL and exact evidence.

## 2. History and repository state

| Step | Commit | Summary |
| --- | --- | --- |
| SP1.1 | `57973807baa9037866ac027238376ffa3b2e322e` | Pinned DropI source import |
| SP1.2 | `cdaf1a59f2fd4dab12ebc1612ea55c301ad569bf` | Daymote identity and runtime isolation |
| SP1.3 | `b061034c830fdcafea534d66ab2ee41ffe8f3bf0` | Baseline verification ([SP1 handoff](SP1_HANDOFF.md)) |
| SP2.1 | `bb74ba54f2b1aa30491bc749c185b72f15c14def` | Owner ID, sessions, scoped device credentials |
| SP2.1.1 | `b7fee5c6d9b9814c017ba87b40403737a2d021c6` | Credential security tests |
| SP2.2 | `ee7147c7b690e668855136cf010c6752bb1c4182` | Memory and revision model |
| SP2.3 | `bcd78a66d97bc38e9544e86155b26349c99f12fc` | Canonical Memory API (Codex) |
| SP2.4 | `25b8d11226e0a0c0102f4a80e803cdbb932d8c1b` | Client cutover, bridge retired ([SP2 handoff](SP2_HANDOFF.md)) |
| SP3.1 | `e2eecff83e2a78d490adaf5fd5d148ac1ee024e9` | Private media storage and lifecycle |
| SP3.2 | `4c469634c131506130acd342c83a142c07e011d9` | Authenticated upload and retrieval |

State when this note was written: repository `C:\lopix\daymote`, branch `main`, HEAD `4c46963` (parent `e2eecff`, 21 paths). SP3.2 is **committed**; there are no uncommitted SP3.2 changes. The working tree and index were clean apart from this new file. The local `origin/main` ref equalled HEAD (`git rev-list --left-right --count HEAD...origin/main` → `0 0`); no fetch was performed, so remote synchronization was not independently verified. SP3.3 should start from `4c46963` plus the owner's commit of this note, if any.

## 3. What SP2.4–SP3.2 built

**SP2.4 (core integration).** Web, phone and Wear moved to `/api/v1/memories`; `/api/v1/captures`, its flag and replay sidecar were removed (schema v5). Web IndexedDB `daymote.pending` v2 and native SQLite `daymote_outbox.db` v2 convert legacy queued rows in their upgrade transactions and quarantine unconvertible rows; the conversion is pinned by [`docs/contracts/legacy-queue-conversion.json`](../contracts/legacy-queue-conversion.json). A minimal web day timeline, phone dictation with every accepted segment, and retry-safe manual revisions were added. Contract: [client contract](../client-contract.md).

**SP3.1 (private media storage).** `backend/media_policy.py` (`MediaPolicy`, root safety, signature allowlist) and `backend/media_storage.py` (`MediaRoot`, `MediaStore`, `MediaError`, `reconcile`). Schema v6 adds `asset_uploads`. Startup validates and binds the media root and reconciles interrupted uploads. Contract: [media contract](../media-contract.md).

**SP3.2 (upload and retrieval).** `backend/media_api.py` routes; declaration changes in `backend/memory_api.py`; `Permission.READ_MEDIA` and `Principal.device_id` in `backend/auth.py`; schema v7 `media_uploaders`; a takeover fence and request-framing checks in `MediaStore.store_original`. Contract: [API](../api.md#media-transfer-sp32).

## 4. Current server contracts

**Schema v7** (`backend/storage.py`, `backend/memory_schema.py`): `owner`, `sessions`, `devices`, `memories`, `memory_assets` (manifest, opaque `storage_key`, `state` pending|ready), `memory_revisions`, `deleted_memories` (ID tombstones), `asset_uploads` (one attempt per asset: `staging` with a staging key, or `failed` with `size_mismatch|digest_mismatch|type_mismatch|too_large|write_failed|interrupted`), `media_uploaders` (device ID or NULL for the owner session). v1–v6 upgrade in one transaction; v8+ is refused without mutation.

**Media root.** `DAYMOTE_MEDIA_ROOT`, default beside the database (`data/daymote.sqlite3` → `data/daymote-media`), bound by a `.daymote-media` owner marker. Layout `staging/<key>.part` and `objects/<k2>/<storage_key>`. Unsafe, public, linked, predecessor-named, shared or foreign roots are refused.

**Lifecycle.** pending → staging → ready, or failed and retryable. Store: authorize uploader, check framing claims, quota and free space, record attempt; stream with a bounded byte count and early signature check; require exact size, SHA-256 and signature; fence (deleted → `asset_not_found`, taken over → `upload_superseded`); atomic rename; ready commit; reply. A memory turns ready in the transaction storing its last asset. Startup `reconcile()` marks interrupted attempts, promotes verified renamed files, removes orphans and reports missing ready originals.

**Limits.** Image 15 MiB, audio 25 MiB, video 80 MiB; 8 assets and 160 MiB per memory; total 2 GiB (`DAYMOTE_MEDIA_QUOTA_BYTES`); staging 512 MiB (`DAYMOTE_MEDIA_STAGING_QUOTA_BYTES`); 64 MiB free-space reserve; upload deadline 10 min, shorter than the 15 min stale takeover; JSON bodies 256 KiB; upload route 80 MiB.

**HTTP flow** (all under `/api/v1`, `Cache-Control: no-store`):

1. `POST /memories` with `assets` (client UUID, kind, display filename, MIME, size, client-computed SHA-256). Policy failure → `422 media_limit_exceeded`; `initial_review` with assets → `422`. While pending, every caller receives the media receipt `{id, captured_at, received_at, state, assets:[{id, state, failure, size_bytes, sha256}]}` (`201` new, `200` identical replay).
2. `PUT /memories/{id}/assets/{asset_id}/content`, raw body, `Content-Type` = declared MIME, optional exact `Content-Length`, chunked allowed. Reply after durable commit: `{memory_id, asset_id, state, size_bytes, sha256, memory_state}`, `201` stored or `200` identical replay.
3. `POST /memories/{id}/finalize` (empty body) → `200` ready receipt, idempotent; `409 media_incomplete` otherwise. `GET /memories/{id}/status` returns the receipt anytime.
4. `GET`/`HEAD /memories/{id}/assets/{asset_id}/content` (owner session and phone via `read_media`): exact bytes, one `Range` → `206`, invalid → `416 bytes */size`, nosniff, sandbox CSP, safe `Content-Disposition`. Browser sessions must send `X-CSRF-Token`, so web playback must fetch via script (SP5 decision).

**Upload authority.** The declaring principal is bound in `media_uploaders`. A device may upload, query status and finalize only its own pending memories; the owner session may act on any. Unbound capture-only → `404` (same as missing); unbound phone → `403 upload_not_authorized`; revoked → `401`. A re-enrolled device takes over only by replaying the exact declaration (all digests); any difference → `409`.

**Error mapping.** `401 unauthorized`; `403 insufficient_scope|upload_not_authorized|invalid_csrf_token|origin_not_allowed`; `404 memory_not_found|asset_not_found`; `408 upload_timeout`; `409 memory_id_conflict|memory_deleted|asset_id_conflict|upload_in_progress|upload_superseded|asset_conflict|media_incomplete`; `413 media_too_large|request_too_large`; `415 unsupported_media_type|type_mismatch`; `422 size_mismatch|digest_mismatch|media_limit_exceeded|invalid_request`; `500 original_unavailable`; `503 write_failed`; `507 quota_exceeded|insufficient_storage`.

**Retry semantics for clients.** Same IDs and identical bytes are always safe to resend. Retryable: network errors, timeouts, `408`, `425`, `429`, `5xx` including `503 write_failed`, `507` (after space frees), `409 upload_in_progress`, `409 upload_superseded` (check status first). Terminal for that payload: `409 asset_conflict|memory_id_conflict|memory_deleted`, `413`, `415`, `422`. Auth pause: `401`/`403` scope errors. A `422 size_mismatch|digest_mismatch` means the local file differs from its manifest, which is a local integrity problem, not a transient error.

## 5. Client architecture and SP3.3 integration points

**Web** (`web/src`): `memories.ts` (types, `textMemory`, `legacyToMemory`, `journalDay`), `records.ts` (`createMemory` with exact acknowledgement, `listDay`, `reviseMemory`), `queue.ts` (IndexedDB `daymote.pending` v2: `memories` store keyed `[owner, memory.id]`, `quarantine` store, `terminalReason`), `useQueue.ts` (commit-before-accept, foreground retry with backoff, auth expiry), `session.ts` (queue owner key `v2:<origin>:<owner_id>`, stable across session rotation), `Workspace.tsx`/`Timeline.tsx`/`day.ts` (honest Pending/Synced/Needs attention). The service worker caches only the public shell. Today `createMemory` accepts only `state: "ready"` text/dictation records and `terminalReason` treats `422` as terminal.

**Native** (`android/`): `core/Memory.kt` (`CaptureDraft.text/dictation`, `MemoryCreate`, `MemoryRecord.acknowledges`), `core/CaptureApi.kt` (OkHttp, no redirects, no automatic retry, 15 s call timeout, `create`, `listDay`, `revise`), `core/LegacyCapture.kt`; `native/SqliteQueue.kt` (v2: `pending`, `acknowledgement`, `quarantine`; `onUpgrade` 1→2), `native/QueueDrain.kt` (`drainQueue`, `QueueFailure` classification, enrollment probe before sending, batch of 20, AUTH pauses the scope), `native/NativeRuntime.kt` (WorkManager unique work `daymote-outbox`, `APPEND_OR_REPLACE` on enqueue, SF.3 `REPLACE` on manual retry), `native/ConnectionStore.kt` (Keystore-encrypted credential; `DeviceConnection.scope` = SHA-256 of canonical URL and owner ID, stable across token replacement). Phone `MobileWorkspace` and Wear `WatchWorkspace` are shells.

**Migration rules.** Bump IndexedDB and SQLite versions; convert inside the upgrade transaction; never drop or cross-route a pending row; quarantine what cannot be converted and keep an explicit recovery path; keep queue scope keys unchanged.

## 6. SP3.3 entry requirements

- Store file bytes outside JSON rows: IndexedDB Blob staging on web; app-private durable files on Android (never only an expiring picker URI). Remove a local original only after a validated finalize receipt or explicit discard.
- Declaration rows carry the full manifest with locally computed SHA-256 and size; persist before reporting "saved".
- Acknowledge a declaration with the media receipt (`state: "pending"` allowed for asset-bearing payloads); acknowledge an upload by matching `asset_id`, `size_bytes`, `sha256`; acknowledge completion only with a `finalize` receipt whose IDs, sizes and digests all match. Extend `createMemory`/`acknowledges` and `terminalReason`/`QueueFailure` deliberately; today both treat any non-ready create as unacknowledged.
- Keep owner and destination scope keys; credential rotation within the same owner and URL must keep the queue. After re-enrollment the client must replay the identical declaration before uploading, because upload authority is bound to the declaring device.
- Classify `409 upload_in_progress|upload_superseded` and `503`/`507` as retryable, and `asset_conflict` and integrity `422`s as blocked; pause the scope on auth failures.
- Do not let a failing large video starve text jobs; bound concurrency and job size; stream files without loading whole videos into memory; full-file restart is enough for V1.
- Use real transfer paths for at least one web and one Kotlin HTTP contract test. `tools/kotlin_live_loopback.py` shows the pattern for a disposable live API driving a Kotlin test.

## 7. Verification evidence and environment

Last executed results (no suites were rerun for this note):

| Step | Evidence |
| --- | --- |
| SP2.4 | Backend 54; web unit 11; Chromium 7/7 groups (live loopback, real SQLite); Kotlin JVM 35 (core 9, native 7, mobile 14, Wear 5); Kotlin live loopback 1; debug APKs, release manifests, instrumentation APK; 4/4 instrumentation on a read-only offline API 37 emulator |
| SP3.1 | Backend 68 (14 media storage tests on real filesystem and SQLite, including a real Windows junction and simulated crash points); Chromium 7/7 twice |
| SP3.2 | Backend 76 (6 media API tests including a live uvicorn raw-socket test, 2 fencing tests); Chromium 7/7 |

Commands (from the repository root; see [runtime](../runtime.md)):

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py .\android\gradlew.bat -p android :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
```

Android, from `android/`, with JDK 17 and SDK 35. The prior runs used the workspace-local JDK under `data/.sp12-verification/jdk17`, an isolated `GRADLE_USER_HOME` under `data/.sp12-verification/gradle-isolated`, the shared cache as `GRADLE_RO_DEP_CACHE`, and the cached Gradle 8.13 distribution with `--offline --no-daemon`:

```powershell
.\gradlew.bat :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun
.\gradlew.bat :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest
```

The emulator run used AVD `Medium_Phone_API_37.0` started with `-read-only -no-window -no-snapshot -port 5580` on a private ADB server (`ANDROID_ADB_SERVER_PORT=18590`), sole-target and airplane-mode checks before installing, and shutdown afterwards. No Wear OS image is installed. Ports: API 18470, Vite 18471, preview 18472, browser tests 18473/18474, Kotlin live loopback 18475.

Known test-harness notes: the browser and live drivers create media roots beside their temporary databases and remove them on exit; a `daymote-qa-*` temp directory from the owner's manual QA exists and is not the agents' to remove.

## 8. Manual QA, deferred QA and risks

Owner-reported SP2.4 checkpoint (development server, temporary database): credential rejection and login, Ctrl+Enter and button capture, Turkish text, ordering and Synced status, multiple revisions with originals preserved, deletion, Copy day, date navigation, empty day, F5/Ctrl+F5 persistence, session continuity, narrow layout. It closes no register item.

Open deferred QA: DQA-001 Watch8 delivery and dictation; DQA-002 phone speech, segments and clipboard; DQA-003 iPhone Safari/PWA/Shortcut; DQA-004 installed desktop PWA; DQA-005 public TLS, hosted runtime, proxy limits, media-root permissions; DQA-006 release signing and same-lineage upgrade with pending data; DQA-007 hosted restore including the media root; DQA-008 real-device media formats and playback (HEIC/HEVC unsupported).

Unresolved risks and open decisions: no expiry for abandoned pending memories and reconciliation only at startup (SP3.4); missing-ready-original repair policy (SP3.4); combined database and media backup (SP3.4); web media playback without CSRF-capable elements (SP5); capture zone and offset not sent by clients; client text limit 10,000 versus server 40,000; phone "today" fixed to Europe/Istanbul; native quarantine has no UI (SP4).

## 9. Remaining roadmap

SP3.3 Durable Media Transfer → SP3.4 Media Integrity (failure windows, cleanup policy, coordinated backup and restore, **official SP3 phase handoff**) → SP4.1 Android Foundation, SP4.2 Instant Media Capture, SP4.3 Video & Gallery Integration, SP4.4 Wear OS Prototype (owner manual QA) → SP5.1 Web Workspace, SP5.2 Universal Capture, SP5.3 Desktop Productivity, SP5.4 Responsive Experience (owner manual QA) → SP6.1 Journal System, SP6.2 AI Editor, SP6.3 Journal Integration → SP7.1 System Integration, SP7.2 Reliability & Security, SP7.3 Release Candidate (comprehensive final QA). Each step's prompt in the master plan is binding.

Authoritative references: [AGENTS.md](../../AGENTS.md), master plan parts 1–3, [API](../api.md), [client contract](../client-contract.md), [media contract](../media-contract.md), [storage contract](../memory-contract.md), [authentication](../auth-contract.md), [runtime](../runtime.md), [deferred QA register](../DEFERRED_QA_REGISTER.md), [SP2 handoff](SP2_HANDOFF.md).
