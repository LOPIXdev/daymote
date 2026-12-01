# Daymote SP5 handoff to Part 3

**Suggested acceptance: PASS — DEFERRED QA.** The web workspace and authenticated mixed-media flow passed the cumulative production browser gate. Backend, native JVM, isolated phone instrumentation and real HTTP cross-client checks passed. Physical and installed-browser verification remains open.

## Repository state and provenance

The pre-step and final HEAD is **5ceed71da5c70519134482150d3b411a41ba8aca** on Daymote's main branch at C:\lopix\daymote. The local origin/main ref matched HEAD at entry. The working tree and index were clean at entry. SP5.4 remains in the working tree with an empty index.

| Commit | Phase outcome |
| --- | --- |
| 9738275 | Accepted SP4 baseline with Android phone and standalone Wear capture, with physical QA deferred |
| ad7ebc1 | SP5.1 adds Capture, Today, Archive, entry detail, settings, and a durable text UI |
| 5058531 | SP5.2 adds keyboard dictation, microphone recording, camera hints and file selection with private Blob staging |
| 5ceed71 | SP5.3 adds screenshot paste, file drop and authenticated original preview, streaming and download |
| SP5.4 working tree | Original Timeline, responsive verification, focused confirmation dialogs, stable Archive focus and archived-day return, visible upload state, and phase closure |

The imported DropI SF.4 source is pinned to 6b326a4ae2beeabe2a2076abf0aecc4869c60ddb. SF.3 commit 35f2e24 supplies the native retry provenance. Daymote keeps separate origins, databases, pending work, credentials and signing identities. The SP4 and SP5 native and backend contracts carry forward. SP5 working-tree changes are confined to web and documentation. [Foundation provenance](../foundation-import.md) · [SP4 handoff](SP4_HANDOFF.md)

## Functional capabilities and evidence

| Platform | Implemented | Automated evidence | Physical and intentionally excluded |
| --- | --- | --- | --- |
| Web/PWA | Typed capture and keyboard dictation with typing fallback, audio recording, photo/video camera hints, file picker, single-image paste and file drop. Today, Archive, original detail, private preview/playback/download, scoped delivery controls and explicit deletion. | Chrome 158 headless and a disposable API cover production installability, cache rotation, responsive layout, original bytes, native ranged playback and expiry. Clipboard events and recorder-error adapters are synthetic. The native Chromium recorder uses generated Web Audio. | Physical keyboard dictation, OS clipboard, camera hints, codec coverage, installed Safari/iOS and desktop PWA behavior and screen readers remain pending. Provider transcription and the Refined editor belong to later work. |
| Android phone | Typed and reviewed multi-round dictation, delegated photo and video capture, AAC/MP4 recording, file import, scoped outbox, Today with date navigation, original playback and confirmed deletion. | Current JVM suites, debug APK, offline API 37 instrumentation and Kotlin real HTTP chain. Instrumentation uses a silent virtual microphone. | Physical capture, picker and codec behavior, vendor scheduling, playback and visible video frames remain pending. The native share target is outside this phase. |
| Wear OS | Standalone delegated speech and fallback typing, single reviewed original, durable scoped outbox, latest validated receipt, retry and one-copy discard. | Current JVM suite, standalone debug APK and shared capture-only contract checks. | Direct Watch8 delivery, provider support, round-screen behavior and physical retry remain pending. An archive, multimedia, companion relay and complications are outside the prototype. |

## Architecture and contracts

The web uses React 19.3.1, TypeScript 5.9.3 and Vite 8.4.0 with Playwright Core 1.62.1 for the browser gate. The FastAPI process serves the canonical API over SQLite metadata and a separate private original-media directory. Native builds use the pinned Android version catalog and separate phone and Wear modules. [Runtime and dependencies](../runtime.md) · [Server storage](../media-contract.md)

- **Routes and reading.** App.tsx and navigation.ts use the public shell at / with hash routes for Capture, Today, Archive, entry UUID and Settings. Workspace.tsx, useJournal.ts, day.ts and Timeline.tsx bind each read to the active session and selected day. The Original renderer uses originalOf, original_note and authorized assets. It retains the latest day and detail in memory, labels stale data and clears the UI on lock. A day request uses GET /api/v1/memories?day=YYYY-MM-DD&limit=100 and at most 20 pages. Signed cursors keep the same bounds. Use the server's journal zone, Europe/Istanbul by default, and ascending captured_at, id. A late receipt or incoming item uses its capture instant, not its receipt time. [API](../api.md) · [Client contract](../client-contract.md)
- **Capture and queues.** Composer.tsx preserves the typed original or one accepted device-keyboard transcript, with an optional original note. Web text fields cap at 10,000 code points. MediaComposer.tsx and useAudioRecorder.ts retain one selected original plus optional note through review. Recordings use an allowed browser-supported MIME, stop by five minutes or 20 MiB, and reject an eventual aggregate beyond 25 MiB. Camera hints may open a picker. mediaFormats.ts checks bounded container signatures. Allowed image formats are JPEG, PNG and WebP. Audio supports AAC, MP4, MPEG, Ogg, WAV and WebM. Video supports MP4 and WebM. Kind limits are 15, 25 and 80 MiB. The API accepts up to eight assets and 160 MiB per memory, and the browser staging budget is 16 jobs and 320 MiB. Codec playback depends on the browser or device. [Media contract](../media-contract.md)
- **Durable delivery.** useQueue.ts retains canonical text until an exact create acknowledgement. mediaTransfer.ts, mediaProtocol.ts and mediaStore.ts use the owner/origin-scoped IndexedDB v3 job, Blob and receipt stores. Pending means saved locally. Uploading reports actual bytes or indeterminate progress. A retry reuses the immutable UUID, capture time, manifest and original bytes. A verified finalization receipt precedes removal and Synced. Settings separates local discard from server deletion. Media transfer runs while the PWA is open and foregrounded. Native core and native modules use SQLite, private original copies, enrolled device scope and separate WorkManager text/media lanes. [Client contract](../client-contract.md#durable-media-transfer)
- **Private originals and auth.** Web uses the same-origin owner cookie and X-CSRF-Token including on API reads. Private responses are no-store. Phone has the device reader and delete grants. Wear and Shortcut use capture-only grants. PrivateMedia.tsx rechecks entry and attachment metadata before mounting a player. usePlaybackAccess.ts authorizes only an active window's registered asset. The service worker passes the exact native Range and the existing cookie/CSRF to the API and returns its response without caching private data. readOriginal validates MIME and exact bounded length before displaying a Blob photo or offering a download. Streaming and offline reopening require the active production worker. With workers blocked, online routes and authorized download work. Hash navigation, logout and failed authorization release old players, previews and journal data. [Auth](../auth-contract.md) · [Runtime](../runtime.md)
- **UX entry points.** App.tsx provides the persistent Capture action and skip control. Workspace.tsx exposes day navigation, the Original Timeline and foreground delivery. ConfirmDialog.tsx supplies initial Cancel focus, Escape and trigger restoration. Entry detail returns to the viewed day after deletion. MediaDelivery.tsx retains the latest verified media receipt. Native Today understands prior dates within the phone surface. [Native setup](../native-setup.md)

## Executed verification

Commands ran on Windows with Python 3.12, Node 26.13.1, Chrome 158.0.8127.89, JDK 17, Gradle 8.13 and Android SDK 35. The browser gate used its temporary SQLite and media directory and local API and preview sockets. Each APK build task succeeded with the existing current build outputs.

```powershell
# Repository root
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q
Push-Location web
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
Pop-Location

$env:JAVA_HOME = "$PWD/android/build/sp41-tools/jdk-17.0.21.1+2"
$env:ANDROID_HOME = 'C:/Users/Berk/AppData/Local/Android/Sdk'
$env:ANDROID_USER_HOME = "$PWD/android/build/sp41-tools/android-user"
$env:GRADLE_USER_HOME = 'C:/Users/Berk/.gradle'
$g = 'C:/Users/Berk/.gradle/wrapper/dists/gradle-8.13-bin/5xuhj0ry160q40clulazy9h7d/gradle-8.13/bin/gradle.bat'
& $g -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:assembleDebug :wear:assembleDebug :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest
& .\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $g -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun

# Select instrumentation only from the previously verified disposable emulator harness.
$daymoteHarness = Get-Content android/build/sp41-tools/run_sp42_emulator.ps1 -Raw
$daymoteSmoke = '(?ms)^    & [^\r\n]*sp42_media_smoke\.py.*?(?=^    }\r?$)'
if ([regex]::Matches($daymoteHarness, $daymoteSmoke).Count -ne 1) { throw 'Unexpected emulator harness' }
$daymoteHarness = [regex]::Replace($daymoteHarness, $daymoteSmoke, { "    `$sp4Outcome = 0`r`n" })
$daymoteHarness = [regex]::Replace($daymoteHarness, '(?m)^    & \$adb -P 18590 devices -l\r?\n', '')
& ([scriptblock]::Create($daymoteHarness))
```

| Gate | Result |
| --- | --- |
| Backend | Exit 0. 85 passed, zero skips. Includes authorization, idempotency, revisions, private media integrity, ranged reads, deletion and restore. |
| Web units and build | Exit 0 for each. 19 unit tests passed. TypeScript, Vite and production service worker built. |
| Browser integration | Exit 0. 23 scenario groups. Checked manifest installability, versioned shell activation, retired shell eviction, no private Cache Storage entries, offline reload and original recovery. Captured text and screenshot/audio/video through the web. An independent phone credential read the same day order and exact originals. Capture-only credentials could write but could not read. Lost replies and invalid finalization preserved the same UUID and bytes until a valid receipt. |
| Responsive and focus checks | Included in the browser exit 0. Widths 360, 390, 768, 1024 and 1440 CSS pixels. Checked long multilingual text in a 16-entry mixed day, an empty day, capture and player fit, reduced-motion preference, simulated safe-area padding, keyboard skip and date boundaries, safe initial Cancel focus and return to the archived day after delete. A separate Chromium context with workers blocked verified the direct entry route and exact download fallback. |
| Kotlin JVM and debug builds | Exit 0. Core 14 passed and 3 conditional skips, native 13 passed and 1 conditional skip, phone 50 passed and 1 conditional skip, Wear 8 passed. Total 85 passed and 5 conditional skips. Phone and Wear debug APKs and both instrumentation APKs built. |
| Kotlin real HTTP loopback | Exit 0. Five passed, zero skips. A phone read a web-authored entry and used its delete grant. A capture-only write reached the owner while archive access stayed denied. The phone capture, shared media staging and drain finalized photo, AAC/MP4, video and imported WAV with exact owner readback. |
| Phone emulator | Exit 0. Phone 3/3 and native 6/6. Read-only Daymote_SP41 AVD, API 37, isolated ADB port 18590, emulator-5580, network restricted, Wi-Fi disabled, airplane mode and null host audio. Tests covered private camera URI scope, media validation and virtual-mic recording, SQLite durability and WorkManager retry. The emulator and private ADB server shut down. |

The viewport screenshots at 360, 768 and 1440 CSS pixels and the 390-by-420 confirmation screenshot were inspected. They live in ignored web/build/sp5.4/. They show synthetic content and native Chromium controls, with a short WAV and a solid-color MP4 decoded in Chromium. A first layout review showed the skip focus outlining the whole journal. The final run targets the heading, uses a safe-area-bounded dialog and keeps focus on the date control or the archived-day return link. Required automated gates completed successfully. Firefox and WebKit runner binaries and a safe Wear AVD were unavailable. Chrome and Edge on the host are both Chromium. The earlier emulator photo/audio and video UI smoke evidence was carried forward from SP4. Final browser hardware, physical devices and release operations remain deferred.

## Deferred QA and Part 3 entry

All existing DQA IDs remain open. DQA-001 covers independent Watch8 delivery and speech. DQA-002 and DQA-008–012 retain phone speech, codec and media behavior, scheduling, keyboard and lifecycle, and visible Android video frames. DQA-003–004 retain physical iPhone and installed desktop PWA behavior, real clipboard, worker ranges, screen-reader and keyboard evidence. DQA-005–007 retain hosted TLS, release signing and restore on isolated storage. The owner moved Manual QA Checkpoint 2 to final QA after SP7.3. [Cumulative register](../DEFERRED_QA_REGISTER.md)

Start SP6.1 after independent SP5.4 technical acceptance and the owner's commit. Compare the new commit's parent with the recorded pre-commit HEAD and its scope with the inventory below. Read AGENTS.md, the QA register, this handoff and Part 3. Resolve any newly discovered authorization, data-loss or mandatory automated failure before proceeding. [Part 3 plan](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_3.md)

- Keep Original bound to MemoryRecord.original_text, original_transcript, transcript_segments, original_note, original_audio_asset_id and authorized assets. Timeline.tsx, itemText in day.ts and originalOf in memories.ts are the existing original-rendering boundary. Preserve exact original Unicode, whitespace and media bytes. Pending copies have no server revision state.
- Add Refined as an explicit view using MemoryRecord.current_revision and version. The existing manual revision endpoint is POST /api/v1/memories/{id}/revisions with id, expected_version, text and note. The current accepted snapshot remains independent of the original. Web reviseMemory in records.ts preserves the current note and can confirm a lost reply via GET of the same revision ID. Handle 409 revision_conflict explicitly. The backend schema/API and unit/browser fixtures provide the manual revision and immutable-source baseline. [Memory contract](../memory-contract.md) · [API revisions](../api.md#item-reads-pages-and-revisions)
- Reuse useJournal for bounded active-session date and detail reads, existing owner session authentication, and the private media components. Model any future AI or accepted-revision tests with synthetic source text and disposable storage and provider responses. Production AI wiring, unaccepted proposal behavior and the Refined editor are Part 3 work. The physical QA and broader product redesign remain scheduled for finalization.

## SP5.4 changed-file inventory

There are 13 modified and three new files. The index is empty.

| Scope | Files |
| --- | --- |
| Web application | web/index.html, web/public/manifest.webmanifest, web/src/App.tsx, ConfirmDialog.tsx (new), MediaDelivery.tsx, Timeline.tsx, Workspace.tsx, style.css |
| Browser harness | web/tests/browser.mjs, capture-browser.mjs, desktop-browser.mjs, responsive-browser.mjs (new) |
| Documentation | docs/DEFERRED_QA_REGISTER.md, docs/client-contract.md, docs/runtime.md, docs/handoffs/SP5_HANDOFF.md (new) |
