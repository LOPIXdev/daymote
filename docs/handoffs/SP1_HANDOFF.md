# SP1 handoff — Daymote isolated baseline

Verified on 2026-12-01. **SP1.3 status — PASS — DEFERRED QA.** The baseline is ready for SP2.1 after owner review and commit. The physical and hosted release checks remain open in the [deferred QA register](../DEFERRED_QA_REGISTER.md).

| Step | Outcome and evidence |
| --- | --- |
| SP1.1 | **PASS — DEFERRED QA.** Imported reviewed source from `LOPIXdev/dropI` SF.4 commit `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb`, tree `c68541c8c8a0e52ac0a520aad24853a0e2ec1cd7`. The import checked 90 pinned files and selected 82. Daymote import commit `57973807baa9037866ac027238376ffa3b2e322e`. [Provenance](../foundation-import.md) |
| SP1.2 | **PASS — DEFERRED QA.** Isolated backend configuration, browser state and Android identity. The scoped tests, web build and merged manifests passed. Daymote isolation commit `cdaf1a59f2fd4dab12ebc1612ea55c301ad569bf`. [Runtime and identity](../runtime.md) |
| SP1.3 | **PASS — DEFERRED QA.** 51 tests passed, with an additional full Chromium smoke run, production web build, two signed debug APKs and merged Android manifest verification. The checkout started clean on `main` at `cdaf1a59f2fd4dab12ebc1612ea55c301ad569bf`. The final unstaged scope updates `docs/runtime.md` and `docs/DEFERRED_QA_REGISTER.md` and adds this handoff. |

## What SP2 inherits

- **Backend.** `backend/main.py` provides `/health`, `/api/v1/auth/login`, `/api/v1/auth/logout` and `/api/v1/captures` create, list, edit and delete. `CaptureCreate` validates a client UUID, valid nonblank Unicode, provenance, and capture time with an explicit offset, then normalizes capture time to UTC. `Storage.create_capture` records UTC receipt time once and preserves the original text. First create returns `201`, exact create replay returns `200` with the current display text, and changed payloads or deleted IDs return `409`. `Storage` keeps the captures, UUID tombstones and hashed sessions in SQLite schema version 1. The current list returns all records ordered by capture time and UUID. `backend/backup.py` supplies the local SQLite copy and integrity check.
- **Access.** `backend/auth.py` provisions distinct owner and shared device credentials through `DAYMOTE_*`. The web session uses the opaque, expiring `daymote_session` cookie with exact origin and CSRF checks. Normal hosting requires HTTPS. The shared device bearer currently has access to all capture routes. API responses use `Cache-Control: no-store`. SP2.1 owns replacing shared device authority with explicitly scoped, revocable access and a stable owner identity.
- **Web.** `web/src/api.ts` and `records.ts` make same-origin requests and validate acknowledgements. `session.ts`, `queue.ts` and `useQueue.ts` manage the browser session and durable `daymote.pending` queue. A credential rotation changes the current queue fingerprint. The row survives but remains hidden until the same credential scope is restored. `web/scripts/worker.js` caches only the public shell. The installable web app uses `/daymote` as its manifest ID.
- **Android.** `:core` supplies `CaptureApi` and capture types. `:native` supplies `ConnectionStore`, `SqliteQueue`, `QueueDrain` and `NativeRuntime`, with Keystore-backed credentials and WorkManager delivery. `:mobile` and `:wear` are independent clients under `dev.lopix.daymote.mobile` and `dev.lopix.daymote.wear`. Phone speech and inbox state live in `AndroidSpeech` and `MobileWorkspace`. Standalone watch capture lives in `WatchWorkspace`. Release manifests disable cleartext. Debug cleartext supports the explicitly disposable provisioning mode.

The verified Python, npm, browser, JDK, Gradle, Kotlin and SDK versions and standard setup commands are in the [runtime guide](../runtime.md). Local API, development web and production preview use `18470`, `18471` and `18472`. Browser smoke used separately verified free ports `18473` for FastAPI and `18474` for the Vite preview, with a temporary SQLite file, generated credentials and a disposable headless profile. The runtime database default is `data/daymote.sqlite3`. The tests did not create that database. No dependency pins or lockfiles changed.

## Executed verification

| Check | Outcome |
| --- | --- |
| `.venv\Scripts\python.exe -m pip check` and installed pin inventory | Exit `0`. All 17 Python pins matched. Installed npm dependencies also matched the package pins and lockfile. |
| `.venv\Scripts\python.exe -m unittest discover -s backend/tests -v` | Exit `0`, 14 in-process API tests with temporary SQLite. Covered auth, origin and CSRF denials, session expiry and logout, request rejection, original text and time, idempotent replay, conflicts and persistent tombstones. |
| `npm.cmd --prefix web test` and `npm.cmd --prefix web run build` | Both exit `0`, four unit tests passed and TypeScript, Vite production build and service-worker generation succeeded. Unit tests covered malformed acknowledgements, request failure and same-ID replay after an edit. |
| `npm.cmd --prefix web run test:browser` | Exit `0`. Headless Chrome used the actual Daymote API and SQLite. Covered sign-in and denial, installability, local identity, offline reload with shell-only caching, quota failure, dropped acknowledgement with exact replay to one record, temporary `503`, session and queue isolation, Unicode clipboard readback, UTC/Istanbul presentation, and tombstones. The phone, Wear and Shortcut requests were synthetic bearer fixtures. |
| Gradle JVM, debug builds and release manifests | Both Gradle invocations below exited `0`. The first reused JVM outputs and built both debug APKs. The second forced all 30 JVM tests to execute again (6 core, 5 native, 14 phone, 5 Wear), regenerated both release manifest outputs and built the instrumentation APK. Gradle resolved AGP `8.13.2` and Kotlin plugin `2.2.21`. |
| APK and manifest inspection | `apksigner verify` and `aapt2 dump badging` returned `0` for both app APKs at the paths in the runtime guide. APKs report minSdk `31`, targetSdk and compileSdk `35`. All four merged manifests matched the app IDs and launchers, disabled backup and limited cleartext to debug. Both Wear variants declared standalone support. Debug builds packaged `libandroidx.graphics.path.so` unstripped. |
| Native instrumentation | Exit `0`, three tests passed on Emulator `37.3.10.0`, Android API `37`, x86_64 Play Store image revision `7`. The fresh AVD used workspace-local data and a private ADB server limited to the emulator. Airplane mode was verified before installation. `SqliteQueueTest` checked exact payload persistence, scope isolation, durable failures and acknowledgements, and discard semantics. `ManualRetryTest` verified SF.3 replacement of delayed WorkManager work. |

Gradle used the installed distribution matching the `8.13` wrapper pin, a workspace-local JDK 17 and writable cache, and the existing shared dependency cache read-only. From the repository root, with `$gradle` set to the cached `gradle.bat`, the commands were:

```powershell
$flags = @('--offline', '--no-daemon', '--max-workers=4', '-Porg.gradle.java.installations.auto-download=false', '-Pandroid.builder.sdkDownload=false', '-Pkotlin.compiler.execution.strategy=in-process', '-p', 'android')
& $gradle @flags :core:test :native:testDebugUnitTest :mobile:testDebugUnitTest :wear:testDebugUnitTest :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest
& $gradle @flags :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:processReleaseMainManifest --rerun :wear:processReleaseMainManifest --rerun :native:assembleDebugAndroidTest buildEnvironment
```

After verifying the disposable AVD name, Android API level, ABI, emulator flag and private ADB target set, the connected commands were:

```powershell
& $adb -P 18590 -s emulator-5580 install -t android/native/build/outputs/apk/androidTest/debug/native-debug-androidTest.apk
& $adb -P 18590 -s emulator-5580 shell am instrument -w -r dev.lopix.daymote.nativecapture.test/androidx.test.runner.AndroidJUnitRunner
```

The initial emulator wait ended at 160 seconds. The same fresh instance completed boot at roughly 162 seconds and passed explicit target verification before installation. The emulator and private ADB server were stopped and the test ports were confirmed free. Daymote counted **51** tests (14 backend + 4 web + 30 JVM + 3 instrumentation). DropI SF.4 reported **50** (13 + 4 + 30 + 3). The one added test checks that legacy environment values cannot supply Daymote defaults. Chromium smoke and build checks are separate in both totals.

## Release limits and SP2.1 entry

DQA-001–007 remain open. There was no installed Wear OS image. Wear evidence was limited to JVM and package checks, so the phone emulator instrumentation does not establish watch delivery. Physical Watch8, phone speech and clipboard, iPhone and installed desktop PWA behavior, public TLS, release signing and hosted restore retain their existing gates. No product feature or branding work was performed in SP1.3. Source and third-party redistribution terms are still governed by the provenance limitations.

Start SP2.1 after the owner reviews and commits this documentation scope. Verify that the reviewed commit descends from `cdaf1a59f2fd4dab12ebc1612ea55c301ad569bf` and matches the recorded paths. Read `AGENTS.md`, the [SP2.1 plan](../../plan/dev-steps/DAYMOTE_MDP_V1_PART_1.md#sp21--authentication--access), the runtime guide and the QA register. Work against synthetic Daymote data. Preserve the existing replay, original-content, time and outbox regressions while replacing shared authorization with a stable owner, revocable device scopes and an explicit compatibility boundary for `/api/v1/captures`. Carry the deferred release checks forward.
