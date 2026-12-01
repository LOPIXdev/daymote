# Daymote SP3 handoff to Part 2

SP3 closes the private media foundation. The suggested phase outcome is **PASS — DEFERRED QA**. Daymote's capture UI and device-specific behavior are separate Part 2 and finalization gates.

## Provenance and phase state

Repository `C:\lopix\daymote` on `main`, configured origin `LOPIXdev/daymote`. Actual pre-commit HEAD for SP3.4 is `eb9d3193a18c13218250c4d834a463bbaea400e6`. The working tree and index were clean at entry, and the local `origin/main` ref matched HEAD. The owner reviews and commits SP3.4 from the working tree.

The inherited source is the pinned DropI SF.4 export `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb`. Daymote keeps separate credentials, app IDs, data, origins and signing. [Source provenance](../foundation-import.md) · [SP2 handoff](SP2_HANDOFF.md)

| Step | Evidence and outcome |
| --- | --- |
| SP3.1 · `e2eecff` | Schema v6 and private media layout, signature and resource limits, upload attempts and startup recovery. |
| SP3.2 · `4c46963` | Schema v7 upload authority, authenticated declaration, raw upload, status, finalization, and private range retrieval. Transition handoff committed separately as `69320d9`. [SP3.2 audit context](SP3_2_CLAUDE_TO_CODEX_HANDOFF.md) |
| SP3.3 · `eb9d319` | Durable IndexedDB Blob and Android file queues, per-item progress, validated receipts, auth pause and independent text and media delivery. |
| SP3.4 · working tree | One write transaction fences promotion through metadata commit. Quiesced reconciliation preserves valid and unreadable finals. Reads, ready PUT replays and finalization reject missing or corrupt bytes. Complete, verified metadata and original-media snapshots restore into a fresh destination. |

SP3.4 changes 12 tracked files and adds seven files, including this handoff. Backend changes are in `backup.py`, `maintenance.py`, `main.py`, `media_api.py`, `media_policy.py` and `media_storage.py`. Tests are in `backend/tests/test_media_api.py`, `test_media_storage.py`, `test_media_backup.py`, the three `backend/tests/fixtures/sp34/` originals, and `web/tests/browser.mjs` for lock-sidecar cleanup. Documentation updates the API, media and runtime contracts and deferred QA register, and adds the maintenance runbook and this handoff.

## Part 2 integration contract

All private routes use `/api/v1` and return `Cache-Control: no-store`. Use an owner cookie with `X-CSRF-Token` for web reads and mutations. Browser mutations also require the configured `Origin`. Android uses scoped bearer enrollment and verifies the owner and role with `GET /auth/device` before sending. Phone enrollment grants archive and media reads and revision writes. Wear and Shortcut have the capture role.

| Route | Contract |
| --- | --- |
| `POST /auth/login`, `POST /auth/logout` | Owner session establishment and closure. Sign-in returns the CSRF token and stable owner ID. |
| `POST /memories` | Stable client UUID and immutable create payload. `201` new or `200` exact replay. A pending media declaration returns a manifest receipt. An already-ready replay can return the full record to a reader. Capture-only text writes receive the minimal receipt. |
| `GET /memories`, `GET /memories/{id}` | Owner or phone reads ready records. Day pages use the configured journal zone, signed cursors, and ascending `captured_at, id`. |
| `POST /memories/{id}/revisions`, `GET /memories/{id}/revisions/{revision_id}` | Owner or phone. Manual writes carry their own UUID and expected version. Originals stay immutable. |
| `PUT /memories/{id}/assets/{asset_id}/content` | Raw original with declared MIME type. Owner or bound uploader. `201` stored, `200` exact replay. Validate both IDs, byte count and SHA-256 before treating an asset as uploaded. |
| `GET /memories/{id}/status`, `POST /memories/{id}/finalize` | Owner or bound uploader, with phone access to ready memories. Status reports metadata. Finalize re-verifies the complete set and returns a digest-bearing ready receipt. |
| `GET` or `HEAD /memories/{id}/assets/{asset_id}/content` | Owner or phone. Full or a single byte range. A verified file gives `200` or `206`. Invalid byte ranges give `416`. Missing or corrupt bytes give `500 original_unavailable`. |
| `DELETE /memories/{id}` | Owner only. `204` commits a tombstone before file cleanup. The tombstone blocks same-ID replay. |

Pending uploads follow their declaring device ID. Owner actions preserve that binding. A replacement device needs the same owner and role, an expired or revoked predecessor, and the exact immutable declaration. An unbound phone is denied pending status, and a capture-only device receives the same missing response for an unrelated upload. [API contract](../api.md) · [Authentication](../auth-contract.md)

Use a new UUID per memory and per asset at capture, and preserve each ID and the exact original across staging and retry. Keep the capture instant at microsecond precision. The API normalizes it to UTC with six fractional digits and preserves submitted offset separately. Journal grouping uses the configured zone, currently Europe/Istanbul by default. Received time is independent of capture time. Existing clients use UTC and leave capture zone and offset optional. Keep every accepted dictation segment and join the original with a newline. [Memory contract](../memory-contract.md)

Attachment bounds are 15 MiB image, 25 MiB audio, 80 MiB video, eight originals and 160 MiB per memory. Allowlisted formats include JPEG, PNG and WebP, AAC, M4A/MP4, MP3, Ogg, WAV and WebM audio, and MP4 and WebM video. Files retain exact bytes and metadata. Signature validation checks the container family. Each local media queue allows 16 jobs and 320 MiB. Server defaults are 2 GiB overall, 512 MiB staging and 64 MiB free-space reserve. Upload deadline is ten minutes and same-asset stale takeover starts after 15 minutes. [Media contract](../media-contract.md)

Server states run from pending to staging to ready, with failed attempts retryable. A memory becomes readable when all its attachments are ready. Client state runs from pending to uploading, with retryable, blocked, auth-paused and cancelled outcomes. An uploaded asset still keeps its local original. Show Synced and release the local original only after validating the entire finalize receipt and committing the local acknowledgement. Explicit discard applies only to local bytes. Full-file retry keeps the same IDs. Browser storage can be evicted, and Android scheduling is subject to the OS.

| Area | Integration points |
| --- | --- |
| Server | `backend/memory_api.py`, `backend/media_api.py`, `backend/media_storage.py` (`MediaStore`, `MediaRoot`, `open_verified`), `backend/media_policy.py` and SQLite v7. |
| Android | `core/Memory.kt` and `CaptureApi.kt` for text and media routes, `core/MediaTransfer.kt` for models and cancellation, `native/MediaOutbox.kt` and `NativeRuntime.kt` for `enqueueMedia`, `observeMedia`, `retryMedia`, `cancelMedia` and `discardMedia`. `SqliteQueue.kt` v3 and `MediaFiles.kt` persist private originals. Text uses the existing `Outbox` and independent WorkManager work. |
| Web | `web/src/records.ts` and `useQueue.ts` for text and journal operations. `mediaTransfer.ts` exposes `stage`, `start`, `snapshot`, `subscribe`, `retry`, `cancel` and `discard`. `mediaProtocol.ts` validates receipts and `mediaStore.ts` commits IndexedDB v3 metadata and Blobs. The service worker caches the public shell. |

Pause on auth or scope denial. Retry transport errors, invalid success receipts, `408`, `425`, `429`, `5xx`, temporary concurrency `409` codes and `507`. Terminal differences include immutable ID or digest conflicts, tombstones, unsupported formats and disallowed size or payloads. On `500 original_unavailable`, retain the local copy and use verified storage recovery. [Exact error mapping](../api.md#media-transfer-sp32) · [Client contract](../client-contract.md#durable-media-transfer)

## Runtime and recovery

Use pinned Python and Node dependencies, JDK 17, Gradle 8.13, SDK 35 and one API worker. Configure `DAYMOTE_DB_PATH`, `DAYMOTE_MEDIA_ROOT`, owner secret, web origin, secure-cookie mode, journal zone and media quotas using the existing environment contract. API startup and explicit maintenance share exclusive database and media-root locks. Quiesced maintenance reclaims abandoned attempt files and generated orphans. Pending manifests and their verified originals are retained until explicit deletion. Use `backend.backup reconcile`, `create`, `verify` and `restore` with explicit private paths. Restore into a fresh directory with the database and media root together. [Runtime](../runtime.md) · [Backup and restore runbook](../storage-maintenance.md)

## Executed SP3.4 gates

Commands ran from the repository root with isolated synthetic fixtures. `$daymoteGradle` is the cached Gradle 8.13 executable with the configured JDK, SDK and isolated cache. Each final command exited 0.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q
.\.venv\Scripts\python.exe -m unittest backend.tests.test_media_api.LiveMediaHttpTest.test_phase_journey_stream_retry_finalize_order_and_delete -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
& $daymoteGradle -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest
.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $daymoteGradle -p android --offline --no-daemon :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
& $adb -P 18590 -s emulator-5580 install -t android/native/build/outputs/apk/androidTest/debug/native-debug-androidTest.apk
& $adb -P 18590 -s emulator-5580 shell am instrument -w -r dev.lopix.daymote.nativecapture.test/androidx.test.runner.AndroidJUnitRunner
```

- **Backend 84 tests.** The standalone real-HTTP phase scenario also passed once. It streamed the checked-in synthetic PNG, PCM WAV and H.264 MP4 under `backend/tests/fixtures/sp34/`, confirmed a text write during a streaming upload, interrupted and retried an upload, discarded an upload reply after commit, validated finalize and SHA-256 retrieval, and checked chronological order, exact replay, credential and scope denials, and tombstones. FFprobe identified all three fixture codecs. Playability on devices remains open.
- **Backup five tests within the backend suite.** A CLI drill created, verified and restored a paired snapshot into a fresh directory, booted the restored API, retrieved a ready original and completed a pending manifest. It preserved the tombstone and the source database and original digests. Negative tests covered either live lock, missing or corrupt ready originals, an uncommitted promotion, tampered snapshot and occupied restore destination.
- **Web 11 unit tests, production type/build, and 10 Chromium groups.** Chromium used a disposable real API and SQLite. Injected network, quota and receipt faults checked retention, scoped retry, no false sync and shell-only caching.
- **Android 41 JVM tests** across core 9, native 13, phone 14 and Wear 5. Two conditional live tests were skipped in the ordinary run and both executed through the disposable real-HTTP driver. The JVM suite also used MockWebServer and temporary files for failure injection. Both debug apps, both release manifests and the instrumentation APK built.
- **Emulator six tests** on the sole read-only API 37 x86_64 phone AVD, verified offline with airplane mode and Wi-Fi off. Tests checked actual SQLite recovery, separate media work replacement, network constraints and unchanged text lane. The isolated AVD and ADB server stopped afterwards. The installed SDK had no Wear image.

The first targeted run exposed a SQLite test handle left open during Windows cleanup. Explicitly closing it fixed the rerun. The first Chromium run passed its assertions and failed directory cleanup because the harness omitted the new sidecars. The harness now removes those files after stopping its services, and the final run exited 0.

## Deferred QA and SP4.1 entry

DQA-001–009 remain open. The hosted paired restore and storage ACLs remain DQA-005 and DQA-007. Release identity is DQA-006. Actual Android camera, recorder and picker, browser camera, microphone and clipboard, iPhone and installed PWA behavior, codec playback and byte-range performance remain under DQA-002–004 and DQA-008. Physical offline retention, OS scheduling and eviction remain DQA-009. Standalone physical Wear delivery remains DQA-001. [Cumulative register](../DEFERRED_QA_REGISTER.md)

V1 keeps pending declarations for explicit owner deletion. Recovery from damaged ready storage uses a verified point-in-time pair. Startup and each read or range verify originals in bounded chunks, increasing read I/O. Site data or app data removal can remove pending captures. OS background behavior and physical playback require finalization evidence.

SP4.1 can start after independent review and the owner commits this SP3.4 scope. Confirm that commit against this pre-commit HEAD and changed-file summary. Read `AGENTS.md`, the Part 2 plan, the contracts and deferred register. Build the phone shell on the canonical Memory API, phone credential, shared text outbox and existing speech lifecycle. Preserve the transport and storage contracts for media entry in SP4.2–SP4.3. [Part 2 plan](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_2.md)
