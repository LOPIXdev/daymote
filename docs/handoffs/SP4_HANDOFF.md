# Daymote SP4 handoff to SP5

**Suggested acceptance: PASS — DEFERRED QA.** The phone capture implementation is ready for automated cross-client integration. The standalone Wear prototype builds and its capture states and shared transport wiring have automated coverage. Direct Watch8 delivery, physical capture and playback, and release signing remain open.

## Repository state and transition audit

Daymote is at `C:\lopix\daymote` on `main`, with origin `https://github.com/LOPIXdev/daymote.git`. The entry working tree and index were clean. The actual pre-commit and final HEAD is `14f2b93e2014e4ed7f61b4716ca9f3ec27f4d3bb`, also the local `origin/main` ref at entry. SP4.4 is in the working tree with an empty index. The recorded first-parent chain is `eb9d319` → SP3.4 `93129b1` → SP4.1 `aa8d207` → SP4.2 `aaccd63` → SP4.3 `14f2b93`. The SP4.3 transition note describes its former uncommitted state at `aaccd63`. The owner subsequently committed that scope.

The pinned DropI SF.4 export is `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb`. SF.3 `35f2e24` supplies the retry provenance. Daymote keeps independent credentials, storage, origins, app identities and signing. The transition audit confirmed the SP4.2 minSdk-compatible header read and review recovery, the old-token journal lock correction, and SP4.3's ranged playback and owner-approved phone delete grant. The shared text worker verifies enrollment before create. A transaction removes a queued row and stores its receipt only after validation. The scheduler keeps separate text and attachment lanes. No blocking predecessor discrepancy was identified. [Provenance](../foundation-import.md) · [SP3 handoff](SP3_HANDOFF.md) · [SP4.3 transition and recovery](SP4_3_CLAUDE_TO_CODEX_HANDOFF.md) · [SF.3 audit](../../plan/dropI-tech-reports/codex-DROP_I_TECHNICAL_FOUNDATION_AUDIT_FOR_DAYMOTE.md)

| Step | Delivered in this phase |
| --- | --- |
| SP4.1 · `aa8d207` | Android Compose Capture and Today, phone credentials, text and multi-segment dictation review, scoped queue, bounded day reads and entry details. |
| SP4.2 · `aaccd63` | Delegated photo capture, foreground AAC/MP4 recording, persistent media review, exact-original staging and interrupted-review recovery. |
| SP4.3 · `14f2b93` | Delegated video and bounded picker imports, local and ranged server playback, pending-media day rows and confirmed phone deletion. |
| SP4.4 · working tree | Delegated Wear speech, fallback text, scoped review and connection recovery, single-copy discard and explicit per-row delivery state with one latest receipt. |

## Architecture and contracts

| Area | Implementation |
| --- | --- |
| API and storage | Python 3.12, FastAPI, one API process, SQLite v7 metadata and private original files. `backend/auth.py`, `memory_api.py` and `media_api.py` enforce owner scope, permission and media ownership. `memory_storage.py` and `media_storage.py` retain exact originals, durable first receipts and deletion tombstones. |
| Shared Kotlin | `android/core/.../Memory.kt` defines `CaptureDraft`, `MemoryCreate` and the canonical record and receipt models. `CaptureApi.kt` verifies `GET /api/v1/auth/device`, submits creates over authenticated HTTP, validates acknowledgements and checks media ranges. `MediaTransfer.kt` provides the attachment manifest, receipt and cancellation primitives. |
| Shared native durability | `android/native/.../ConnectionStore.kt` stores a Keystore-encrypted bearer in app-private non-backup data. `SqliteQueue.kt` v3 and `MediaFiles.kt` commit scoped text and private byte copies. `NativeRuntime.kt`, `QueueDrain.kt` and `MediaOutbox.kt` run WorkManager delivery. The Wear runtime enforces the capture role when saving or loading credentials. Text enqueue uses `APPEND_OR_REPLACE`, resume uses `KEEP`, and explicit retry requests `REPLACE` under the drain lock before clearing an authorization pause. The `CONNECTED` constraint and exponential 30-second backoff remain in effect. |
| Phone | `android/mobile/.../MainActivity.kt` and `AndroidSpeech.kt` handle capture intents, the recognizer and permissions. `MobileWorkspace.kt`, `DaymoteApp.kt` and `TodayPane.kt` provide capture, day and detail states. `MediaCapture.kt`, `AndroidMedia.kt` and `MediaCapturePanel.kt` handle review, byte validation and enqueue. `MediaPlayback.kt` and `MediaRange.kt` provide on-demand local and authorized ranged playback. |
| Wear | `android/wear/.../MainActivity.kt` delegates input and protects the Connection screen. `WatchWorkspace.kt` tracks one delegated round and an exact original, keeps UUID, time and scope through review, and observes the shared outbox. `WatchApp.kt` exposes Speak → Review → Send and a separate Delivery screen, with round-screen padding and 48 dp minimum action heights. |
| Web baseline for SP5 | React 19, TypeScript and Vite. `web/src/records.ts` and `session.ts` use the owner session, `useQueue.ts` manages canonical text, and `mediaTransfer.ts`, `mediaProtocol.ts` and `mediaStore.ts` provide durable IndexedDB media jobs and receipt validation. The service worker caches the public shell. |

- `GET /auth/device` verifies owner and role before pending creates under `/api/v1`. Phone may create, list, read, edit, download and delete. Wear and Shortcut use separate revocable capture-only credentials. Capture-only callers cannot list, read, edit, download or delete memories. Web uses a same-origin owner cookie and `X-CSRF-Token`, with origin validation for mutations. Private responses are `no-store`. [Auth](../auth-contract.md) · [API](../api.md)
- Preserve one UUID, microsecond capture instant, original text or accepted segments, and frozen create payload. `201` creates and `200` replays the same payload. A capture-only text receipt contains `id`, `captured_at` and `received_at`. The worker checks both identity fields and timestamp parsing before removal. The native scope is canonical API URL plus owner ID. Same-scope replacement retains work, and a different owner or destination selects its own queue. [Memory](../memory-contract.md) · [Client](../client-contract.md)
- **Pending** is durable local acceptance. **Retry queued** confirms WorkManager accepted replacement. **Blocked** indicates a terminal rejection or an authorization pause. **Latest receipt · Synced** is the most recently validated receipt in that scope. Each pending copy remains individually visible and discardable on the watch. The watch stores one latest receipt and no archive. Phone media additionally reports uploading, uploaded assets, retryable, auth paused and cancelled states. Finalization validates the entire manifest before releasing original bytes. [Wear state contract](../client-contract.md#standalone-wear-capture-sp44) · [Media transfer contract](../client-contract.md#durable-media-transfer)
- Day reads use the server's journal zone, ascending `captured_at, id`, signed cursors, at most 100 items per page and up to 20 pages for native day reads. API caps include 40,000 code points per text field, 40 transcript segments and a 256 KiB general request body. The watch accepts up to 10,000 code points per original or reviewed field and one transcript segment. Phone supports one primary attachment plus an optional note. Shared media limits are 15 MiB photo, 25 MiB audio, 80 MiB video, eight assets and 160 MiB per memory. The native media queue keeps up to 16 jobs and 320 MiB per installation. [Memory](../memory-contract.md) · [Media](../media-contract.md)

## Platform evidence

| Capability | Android phone | Wear OS |
| --- | --- | --- |
| Text and speech | Text and reviewed multi-segment dictation implemented. State tests and live HTTP cover canonical originals. Physical microphone, language and lifecycle checks remain open. | One delegated final transcript, optional display correction and text fallback after unsuccessful or canceled speech. JVM tests cover provider outcomes and exact original retention. Watch recognizer, keyboard and round-screen behavior remain open. |
| Media | Camera photo/video, microphone audio and system picker import implemented. JVM, real HTTP and phone instrumentation cover validation, private files and byte integrity. Prior SP4.3 emulation reached playback completion. Visible frames remain unverified and the separate height cap was corrected and compiled. OEM output, picker providers and real audio/playback remain open. | Camera, video, uploads of attachments and original audio recording are outside the prototype. |
| Read, playback and delete | Today and entry detail read the private day and originals. Live HTTP confirms ranges and phone deletion. Physical playback and cross-client behavior remain open. | Capture-only backend access and local pending copies. Automated authorization checks cover archive and original-byte denial. Archive, relay, companion sync, Tiles, complications and smart glasses are outside the prototype. |
| Delivery | Separate SQLite text and media lanes. Offline phone instrumentation covers durability, queue isolation and WorkManager replacement. Physical scheduling and release upgrade remain open. | Shared text worker and trusted HTTPS, state and receipt regressions plus APK/manifest inspection. No installed Wear AVD. DropI Watch8 reached speech review and Pending with direct POST still unattributed. Daymote direct Watch8 delivery remains deferred. |

Both debug APKs are under their module's `build/outputs/apk/debug/` directory. The final Wear APK is `android/wear/build/outputs/apk/debug/wear-debug.apk` (28,140,172 bytes, SHA-256 `35a469be37c1b2548af9908b1f9f679dcdc7905dfac99edd441a571c148788b1`). Packaged identity is `dev.lopix.daymote.wear` with a required watch feature, standalone metadata true, minSdk 31, targetSdk 35, backup disabled and no microphone, camera or media-read permission. Debug permits cleartext subject to the client's private-IP/loopback restriction. Both merged release manifests disable cleartext and backup. Wear release keeps the same package and standalone metadata. [APK paths, provisioning and Checkpoint 2](../native-setup.md)

## Executed verification

From the repository root. Windows uses JDK 17, cached Gradle 8.13, SDK 35 and the pinned Python environment. The test driver uses a disposable loopback API and temporary SQLite and media storage. Use the configured `$g` below for the offline commands in this workspace.

```powershell
$env:JAVA_HOME = "$PWD/android/build/sp41-tools/jdk-17.0.21.1+2"
$env:ANDROID_HOME = 'C:/Users/Berk/AppData/Local/Android/Sdk'
$env:ANDROID_USER_HOME = "$PWD/android/build/sp41-tools/android-user"
$env:GRADLE_USER_HOME = 'C:/Users/Berk/.gradle'
$g = 'C:/Users/Berk/.gradle/wrapper/dists/gradle-8.13-bin/5xuhj0ry160q40clulazy9h7d/gradle-8.13/bin/gradle.bat'

.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q
& $g -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest
& .\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $g -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
& $g -p android --offline --no-daemon :wear:testDebugUnitTest --rerun :wear:assembleDebug :wear:processReleaseMainManifest
.\.venv\Scripts\python.exe android/build/sp41-tools/api_level_scan.py "$env:JAVA_HOME/bin/javap.exe" "$env:ANDROID_HOME/platforms/android-35/data/api-versions.xml" 31 android/mobile/build/tmp/kotlin-classes/debug android/wear/build/tmp/kotlin-classes/debug android/native/build/tmp/kotlin-classes/debug

$daymoteAapt = "$env:ANDROID_HOME/build-tools/35.0.0/aapt.exe"
$apk = 'android/wear/build/outputs/apk/debug/wear-debug.apk'
& $daymoteAapt dump badging $apk
& $daymoteAapt dump xmltree $apk AndroidManifest.xml
Get-FileHash -Algorithm SHA256 -LiteralPath $apk
Get-Content android/mobile/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml
Get-Content android/wear/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml
```

The instrumentation run reused the existing read-only API 37 phone AVD and private ADB server on port 18590. The verified harness disabled Wi-Fi, used airplane mode and null host audio, and targeted only `emulator-5580`. This wrapper selects the existing phone and native `am instrument` commands and skips the legacy UI smokes.

```powershell
$daymoteHarness = Get-Content android/build/sp41-tools/run_sp42_emulator.ps1 -Raw
$daymoteSmoke = '(?ms)^    & [^\r\n]*sp42_media_smoke\.py.*?(?=^    }\r?$)'
if ([regex]::Matches($daymoteHarness, $daymoteSmoke).Count -ne 1) { throw 'Unexpected emulator harness' }
$daymoteHarness = [regex]::Replace($daymoteHarness, $daymoteSmoke, { "    `$sp4Outcome = 0`r`n" })
& ([scriptblock]::Create($daymoteHarness))
```

- **Backend, exit 0.** 85 passed, zero skipped. Coverage includes private receipt shape and capture-only read, list, revision, asset-byte and delete denials. Phone delete tombstones the memory.
- **Cumulative Android, exit 0.** Core 14 passed / 3 conditional skips, native 13 / 1, phone 50 / 1, Wear 8 / 0. Both debug APKs, both release manifests and both instrumentation APKs built. The final Wear-only rebuild and all eight Wear tests exited 0 after a UI and state cleanup.
- **JVM fakes and MockWebServer.** Wear tests cover the first final transcript, no match, cancel and late callbacks, permission, provider and network errors, keyboard fallback, no connection, failed enqueue, owner and URL isolation, stable UUID/time, Pending and Blocked, one-copy discard and a latest receipt among other pending rows. Shared drain tests reject wrong-ID, wrong-time and malformed receipts, retain exact payload on lost replies, block foreign enrollment before a create body and validate replay before removal.
- **Live driver, exit 0.** All five conditional tests passed with zero skips. The Kotlin capture-only write reached the owner day and replayed without archive access. A phone read the web-created entry and deleted a memory with owner confirmation. The real phone capture state machine passed a photo, recording, video and imported WAV into shared staging and finalize. Owner byte equality and private ranged reads passed.
- **Build inspection and minSdk scan, exit 0.** Final APK and merged release manifests passed the checks above. The SDK API scan checked 257 classes and 2,333 platform references with no minSdk 31 violations. Full Android lint was outside this gate.
- **Phone emulator, exit 0.** Phone instrumentation passed 3/3 and native instrumentation passed 6/6, with zero skips. The former covered private camera URI grants, media validation and AAC/MP4 recorded through the silent virtual microphone. The latter covered SQLite reopen, migration, scope isolation and separate WorkManager lanes, including replacement of text work in backoff while retaining `CONNECTED`. The isolated emulator and ADB server shut down.

The initial restricted backend attempt was stopped and rerun with loopback access. Gradle first failed to reach its local daemon, then reported missing Android Gradle Plugin metadata in the workspace-only cache. The full gate recovered with the existing complete cache in offline mode. The first APK assertion assumed unindented `aapt` feature lines, and the first instrumentation wrapper matched too broadly and failed to parse before boot. Both checks were corrected. No Wear AVD or physical device was used. The phone UI smoke and web browser suites were outside this targeted rerun. SP4.2–SP4.3 phone UI smoke evidence remains in the earlier transition note.

## Deferred QA and SP5 entry

DQA-001–012 remain open. DQA-001 covers Watch8 standalone direct HTTPS delivery, exact originals, provider availability, round layout and offline recovery. DQA-002 and DQA-008–012 carry forward phone speech, codecs, scheduling, lifecycle, camera, import and playback. DQA-012 retains visible-frame uncertainty from SP4.3. DQA-003–004 cover installed browser and iOS behavior, DQA-005 hosted TLS, DQA-006 release signing and upgrades, and DQA-007 hosted restore. Unsaved Wear review is in memory. The latest receipt covers one item per scope. Existing native quarantined legacy captures are retained without a recovery UI. [Cumulative register](../DEFERRED_QA_REGISTER.md) · [Checkpoint 2 setup](../native-setup.md#checkpoint-2)

SP5.1 starts after independent SP4.4 approval and the owner's commit. The owner runs Manual QA Checkpoint 2 after that commit. Record its findings and resolve any shared auth, data-loss or build blocker before proceeding. Watch-only hardware gaps remain prototype QA. At SP5 entry, compare the actual committed tree with the pre-commit HEAD and the inventory below. Read `AGENTS.md`, the current Part 2 plan, this handoff and the deferred register. Review the existing React workspace, session, queues and service worker. Use the canonical day/cursor and scope contracts for Capture, Today, Archive and entry detail. Preserve the same-origin security and transfer contracts. [Part 2 plan](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_2.md#sp51--web-workspace)

## SP4.4 changed-file inventory

| Scope | Paths |
| --- | --- |
| Wear application | `android/wear/src/main/kotlin/dev/lopix/daymote/wear/` → `MainActivity.kt`, `WatchApp.kt`, `WatchWorkspace.kt` |
| Wear test | `android/wear/src/test/kotlin/dev/lopix/daymote/wear/WatchWorkspaceTest.kt` |
| Shared native runtime and tests | `android/native/src/{main,test,androidTest}/kotlin/dev/lopix/daymote/nativecapture/` → `NativeRuntime.kt`, `QueueDrainTest.kt`, `ManualRetryTest.kt`, respectively |
| Existing documents | `docs/DEFERRED_QA_REGISTER.md`, `docs/client-contract.md`, `docs/runtime.md` |
| New documents | `docs/native-setup.md`, `docs/handoffs/SP4_HANDOFF.md` |

Ten tracked files are modified and two documentation files are new. The index is empty. Backend, web, phone source and manifest declarations are inherited from the committed tree.
