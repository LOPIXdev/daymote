# Daymote SP4.3 handoff for Codex

This note hands Daymote from the Claude Code sessions (SP4.2 recovery and SP4.3) to a fresh OpenAI Codex session for **SP4.4 — Wear OS Prototype**. It does not replace the official SP4 phase handoff (`docs/handoffs/SP4_HANDOFF.md`) that SP4.4 must create. The contracts in `docs/` and the master plan are authoritative; this note points into them.

## 1. Product, scope and method

Daymote is a single-owner private journal: capture a thought or moment with minimal friction, organize it later. V1 brings text, dictation, photos, audio and video into one private archive. It preserves originals exactly and later adds deliberate manual or AI-assisted journal editing. The responsive web app and the Android phone are the core clients. Wear OS is a bounded standalone dictation and queued-delivery prototype. Raw watch audio, Tiles, complications and smart glasses are outside V1. Context: [mission](../../plan/mission/what-is-DAYMOTE.md), [product vision](../../plan/mission/DAYMOTE_MASTER_V2.md).

**Stack:**
- Python 3.12, FastAPI, SQLite metadata and a private filesystem media root.
- React 19, TypeScript and a Vite PWA.
- Kotlin with Compose, OkHttp, WorkManager and Android Keystore, in the Gradle modules `:core`, `:native`, `:mobile` and `:wear`.

DropI (`LOPIXdev/dropI` SF.4) is read-only provenance and shares no credentials, data, origins or signing identity ([provenance](../foundation-import.md)).

**Method:**
- Follow [AGENTS.md](../../AGENTS.md) and the master plan: [Part 1](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_1.md) (SP1–SP3), [Part 2](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_2.md) (SP4–SP5), [Part 3](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_3.md) (SP6–SP7).
- Implement only the assigned step, in English (code, UI and docs).
- Agents never stage, commit, push, tag, deploy or create external resources. An independent ChatGPT reviewer evaluates each evidence report, and the owner commits manually.
- Verification is automated and proportionate: synthetic fixtures, temporary SQLite and filesystem, headless Chromium, and only explicitly safe emulators.
- Owner manual QA checkpoints come **after SP4.4** (next) and after SP5.4, with comprehensive final QA after SP7.3.
- Physical and hosted gaps go in the [deferred QA register](../DEFERRED_QA_REGISTER.md). Automated failures and security or data-loss blockers are never deferred.
- Report with PASS, PASS — DEFERRED QA, HOLD or FAIL.
- A substantial independent UI/UX redesign is planned **after SP7.3**. Until then keep the existing functional Compose and web UI and avoid redesign work.

## 2. History and repository state

| Step | Commit | Summary |
| --- | --- | --- |
| SP3.3 | `eb9d3193a18c13218250c4d834a463bbaea400e6` | Durable native and web media transfer |
| SP3.4 | `93129b198e4972e6366e81aecae83ed58076a366` | Media integrity, backup drill ([SP3 handoff](SP3_HANDOFF.md)) |
| SP4.1 | `aa8d207c9d69e12c7763d0db4ad48d09ab842daa` | Android capture shell, text and dictation |
| SP4.2 | `aaccd63ff2fe3f52da5c42c383648f02187d8e4f` | Instant photo and original audio capture |

Earlier commits are listed in the [SP3.2 handoff](SP3_2_CLAUDE_TO_CODEX_HANDOFF.md#2-history-and-repository-state).

**State when this note was written:**
- Repository `C:\lopix\daymote`, branch `main`, HEAD `aaccd63` (SP4.2). Nothing is staged.
- **SP4.3 is uncommitted.** 29 tracked paths are modified, plus 3 new source files and this note.
- SP4.4 should start from the owner's SP4.3 commit. Confirm with `git log -1` and `git status` first. Do not assume a SHA.

## 3. SP4.2: interrupted Codex work, recovery and closure

Codex reached its usage limit mid-SP4.2, leaving 17 uncommitted paths. Claude audited them read-only and then completed the step. These were the corrections:

1. **API 33 crash.** `InputStream.readNBytes` would crash Android 12/12L (minSdk 31). It was replaced by the bounded `readPrefix`/`hasIsoFileType` in `MediaCapture.kt`.
2. **Stale authorization lock.** An `AUTH_PAUSED` media job or an AUTH text failure left over from a replaced token locked Today for a valid new token. Now only a rejection that appears *while the current connection is bound* locks the day. After a token change, the journal read decides access.
3. **Launch mode.** The unneeded `singleTask` launch mode was removed. It made the launcher close an open camera and discard the photo.
4. **Smaller fixes.** The recording timer moved to a monotonic clock. A recorder that fails to start is released and its file removed. The 32 MiB storage-pressure refusal is now testable. The review draft and pending camera result are recovered even when the saved connection cannot be read.
5. **Emulator harness.** The isolated harness now uses `-audio none`, so the guest microphone is silent and the host audio device is never opened. It also resolves the camera app at run time and waits for the package manager.

Crash-window tests cover the gap between enqueue and review cleanup: no lost original, no second identity, no duplicate job, no false Synced. The owner committed SP4.2 as `aaccd63` after review.

## 4. SP4.3 implementation

### Capture (`android/mobile/.../mobile/`)

- **`MediaCapture.kt`**
  - `CaptureMedium` is now `PHOTO`, `VIDEO` and `AUDIO`, each with its allowed formats.
  - `MediaPhase` gains `PICKER` and `IMPORTING`.
  - `MediaDraft.imported` is persisted as a trailing field, and SP4.2 drafts still restore. `payload()` sends `audio_recording` only for phone recordings; camera video and every import use `media_import`. `filename` is generated, never taken from the provider.
  - `signatureTypes()` mirrors the server's 64-byte signature table.
  - `copyBounded()` streams 64 KiB buffers, stops one buffer past the kind limit and deletes partial copies.
  - `MediaCapture.prepare(medium, import)` and `importResult(id, MediaSource?)` handle the import flow: a provider-declared size is an early hint only, a storage check covers the declared size plus 32 MiB, Cancel import stops the copy, and an interrupted copy is discarded after process death with a message. Rejections give precise messages, and the provider source is never touched.
- **`AndroidMedia.kt`**
  - `CaptureVideoContract` uses `ACTION_VIDEO_CAPTURE` with an app-owned FileProvider URI. It sends a 60-second duration hint and an 80 MiB size hint. Both are hints only; the actual bytes are enforced after capture.
  - `pickedSource()` reads the declared size and opens the URI once.
  - `validateAndroidMedia()` intersects the signature types with the medium's allowlist. A photo must decode with `ImageDecoder`. Audio needs an audio track and no video track; video needs a video track.
- **`res/xml/capture_file_paths.xml`** exposes only `instant-capture/photos/` and `instant-capture/videos/`. Imports live in the unexposed `instant-capture/imports/`.
- **`MainActivity.kt`**
  - Camera launchers for photo and video.
  - `PickVisualMedia` for images or video (no media permission; the library falls back to the document picker) and `OpenDocument(audio/*)`.
  - Camera and picker round IDs survive recreation. No new permissions.
- **UI.** `MediaCapturePanel.kt` and `DaymoteApp.kt` offer five capture modes. Photo, Video and Audio each have a capture button and a Choose button. Review offers Retake or Choose another, Cancel, an optional note and Send, with a "copy saved on this phone" label.

### Presentation, retrieval and deletion

- **`:core` `CaptureApi`**
  - `delete(id)`.
  - `readMediaRange(memoryId, asset, offset, length)`. It requires `206` with an exact `Content-Range` and MIME type and a bounded body, refuses redirects, sends the bearer token only in the header, and keeps no cache. It retries once after a dropped connection only (an idle pooled connection, found on the emulator); HTTP and protocol errors are never retried.
  - `readMedia(...)` reads a whole photo of at most 16 MiB in one range.
  - `MemoryRecord` gains `assets: List<ReaderMediaAsset>` (now public) and `originalAudioAssetId`.
- **`MediaRange.kt`**: `RangeReader`, a bounded random-access reader with 256 KiB blocks, at most four cached in memory, and a non-blocking `close`.
- **`MediaPlayback.kt`**: `MediaPlayback` (local file or remote `RemoteMediaDataSource`, audio or SurfaceView video, explicit Play/Stop, released on stop, dispose and `ON_STOP`, no autoplay), `RemoteImage` and `decodePreview`. Debug builds log playback lifecycle and errors under the `DaymoteMedia` tag, with no URLs, tokens or content.
- **`MobileWorkspace.kt`**
  - `loadImage` locks the day on 401/403 and rethrows other errors to the view.
  - `mediaReader` stops sending after a connection change.
  - `deleteRecord` removes the entry only after `204`. A failure keeps it as "deletion unconfirmed"; 401/403 locks the day.
- **`TodayPane.kt` and `CaptureState.kt`**
  - Attachment summaries on day cards.
  - `TimelineEntry.PendingMedia` rows ("Saved on this phone · state"); a server copy with the same ID stays hidden until the local acknowledgement.
  - Entry detail shows the server photo or player per asset, and Delete entry with a confirmation dialog.

### Backend (owner-approved contract change)

`backend/auth.py` grants the phone role `Permission.DELETE`. Capture-only stays denied. Three backend tests were updated to assert that phone delete succeeds and capture-only gets 403. Revoking the phone's device ID removes the grant. Docs: [auth contract](../auth-contract.md), [API](../api.md).

**Not implemented:** an Android share target (optional in the plan) and a scripted picker UI flow on the emulator.

## 5. Contracts to carry forward

- **Client contract.** [Client contract](../client-contract.md), sections *Android instant photo and audio (SP4.2)* and *Android video, file import and media entries (SP4.3)*. Format allowlist and limits: images 15 MiB, audio 25 MiB, video 80 MiB, 160 MiB per memory, 8 assets per memory, and a native queue cap of 16 jobs / 320 MiB.
- **Authorization.**
  - Phone: create, read, edit, delete, read media.
  - Capture-only (Wear, Shortcut): create only, receipt-only responses, no list, read, edit, download or delete.
  - Queues are keyed by API URL and owner. A replacement token for the same owner keeps queued work; a different owner or URL selects another queue.
- **Shared native layer for Wear (`android/native`).**
  - `Outbox` (text queue), with `observe`, `enqueue`, `retry` and `discard`.
  - `MediaOutbox`, with `observeMedia`, `enqueueMedia`, `retryMedia`, `cancelMedia` and `discardMedia`.
  - `NativeRuntime` (SQLite `SqliteQueue`, Keystore `ConnectionStore`, WorkManager workers). `DeviceConnection.scope` and `mediaAuthKey`.
  - Text `QueueFailure` values include `AUTH`, `NETWORK`, `SERVER`, `UNCONFIRMED`, terminal `CONFLICT` and terminal `DELETED`. Media states are `PENDING`, `UPLOADING`, `UPLOADED`, `RETRYABLE`, `BLOCKED`, `AUTH_PAUSED`, `CANCELLED` and `SYNCED`.
  - Wear uses the text `Outbox` with a capture-only token. SP4.4 must not give Wear read, download or delete access.

## 6. Verification evidence and commands

Commands run from the repository root. `$g` is the cached Gradle 8.13 at `%USERPROFILE%\.gradle\wrapper\dists\gradle-8.13-bin\5xuhj0ry160q40clulazy9h7d\gradle-8.13\bin\gradle.bat`. `JAVA_HOME` is `android\build\sp41-tools\jdk-17.0.21.1+2` and `ANDROID_HOME` is `%LOCALAPPDATA%\Android\Sdk`. Android lint artifacts are not cached offline. The offline substitute `android/build/sp41-tools/api_level_scan.py` checks compiled classes against the SDK `api-versions.xml`.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q
& $g -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest
.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $g -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
.\android\build\sp41-tools\run_sp42_emulator.ps1            # full gate: instrumentation, SP4.2 and SP4.3 smokes
.\android\build\sp41-tools\run_sp42_emulator.ps1 -Sp43Only  # SP4.3 smoke only
```

Final SP4.3 outcomes on the final source:

- **Backend:** 85 tests passed.
- **Kotlin JVM:** 82 tests ran and passed: core 14, native 13, mobile 50, Wear 5. The 5 live tests are skipped in an ordinary run; all 5 passed through the live driver.
- **Builds:** phone and Wear debug builds, both release manifests and both instrumentation APKs built.
- **API-level scan:** 223 classes, no reference above minSdk 31.
- **Emulator:** phone instrumentation 3/3 and native instrumentation 6/6 passed. The SP4.2 photo/audio smoke passed. The SP4.3 smoke passed as one targeted run after its harness fixes; see the list below and the SP4.3 report.

Key evidence:

- **Live chain.** The real `MediaCapture` handed a camera photo, a recording, a camera video and an imported WAV of unknown size to the outbox contract. The shared `MediaFiles` and `drainMedia` code finalized all four against a disposable API with owner byte equality. Range reads matched the originals, and a phone delete was confirmed as a tombstone by the owner session.
- **Emulator.** Read-only API 37 x86_64 AVD `Daymote_SP41`, private ADB on 18590, airplane mode on, `-audio none`, emulated cameras. The SP4.3 smoke reaches a disposable host API only through `adb reverse`.

**Known emulator limits:**
- Uploads stay Pending because WorkManager has no network.
- `uiautomator dump` waits for an idle UI, so playback is asserted from the debug log.
- **Visible video frames are unverified.** The remote video was prepared, played to completion (5.7 s) and released, and its surface took the clip's portrait size. The `screencap` taken during playback still showed a black surface under `-gpu swiftshader_indirect`.
  - The player attaches the SurfaceView display after `prepareAsync` once the surface exists. MediaPlayer supports this, but early frames can be dropped.
  - No player or surface defect was found. A height-cap ordering bug seen in the same screenshot was fixed. Physical confirmation is under DQA-012.
- The virtual microphone once failed `MediaRecorder.start` right after a cold boot; only the instrumentation test retries it.
- Synthetic text entry occasionally truncates, and the harness retries once.
- There is no Wear system image (inherited from SP3), so SP4.4 Wear evidence is JVM tests, builds and manifest inspection unless a safe Wear AVD exists.

## 7. Deferred QA, risks and SP4.4 entry

**Deferred QA.** [Register](../DEFERRED_QA_REGISTER.md): DQA-001 to DQA-012. Physical phone media is under DQA-008 (formats and playback), DQA-009 (scheduling and storage), DQA-010 (keyboard and lifecycle), DQA-011 (instant photo and audio) and DQA-012 (video, picker import, playback and deletion). Watch items are under DQA-001 (Watch8 delivery) and DQA-006 (signing).

**Open risks:**
- Codec support beyond container signatures.
- OEM camera apps ignoring the hints.
- Cloud-backed picker providers.
- Ranged playback on poor networks.
- The new phone delete grant on a lost phone, mitigated by revocation.
- Android lint not run offline.

**SP4.4 entry:**
- The owner has committed SP4.3, and the working tree is clean apart from owner changes.
- Read `AGENTS.md`, the SP4.4 prompt in Part 2, this note, `docs/DEFERRED_QA_REGISTER.md` and the Wear code (`android/wear`: `MainActivity`, `WatchWorkspace`, `WatchApp`).
- Keep the standalone app ID, the capture-only token and the direct backend path, with no phone relay.
- Run the shared outbox regression, Wear unit tests, `:wear:assembleDebug` and release manifest inspection.
- Create the official `docs/handoffs/SP4_HANDOFF.md` with the phone and watch capability matrix.
- The owner's manual QA checkpoint follows SP4.4.
