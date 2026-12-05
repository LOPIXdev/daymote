# Daymote SP7 handoff — engineering cycle closure

**Engineering verdict: RC0 — Development Complete / Manual QA Pending (suggested PASS — DEFERRED QA).** SP7 integrated, hardened and regressed the whole system with automated evidence. No known critical shared security, data-loss, contract or build blocker remains. [RC0 record](../release-rc0.md)

**Separately, these remain on HOLD:**

- physical and installed-browser QA;
- the real host, TLS and restore drill;
- live AI provider approval;
- release signing;
- final branding;
- public release.

This handoff is not a release certificate. It ends the SP1–SP7 development plan. No next phase starts automatically.

## Repository state and provenance

Daymote's `main` branch lives at `C:\lopix\daymote`. SP7.3 entered at **`4dcc334`** with a clean tree. SP7.3 changes remain in the working tree with an empty index. The owner commits after review, so the future SHA is not recorded here.

| Commit | Outcome |
| --- | --- |
| `03c2d77` | SP6.3, the accepted journal phase baseline ([SP6 handoff](SP6_HANDOFF.md)) |
| `174ba91` | SP7.1, system integration: cross-client, media and journal scenarios across raw HTTP, native drains and headless Chrome ([integration verification](../integration-verification.md)) |
| `4dcc334` | SP7.2, reliability and security baseline: security suite, production-like check, release-manifest check, runbook ([security baseline](../security-baseline.md)) |
| SP7.3 working tree | Release-candidate regression, one bounded phone fix, RC0 record, register consolidation, this handoff |

DropI (`6b326a4`) remains read-only provenance. Daymote keeps its own app IDs, origins, databases, media roots, credentials, pending data and debug signing material. No DropI data or physical evidence is counted as Daymote acceptance.

## Step outcomes

| Step | Outcome | Evidence |
| --- | --- | --- |
| SP7.1 System Integration | PASS — DEFERRED QA. Committed. No product defect. Harness races fixed. | backend `test_integration.py`, `CrossClientLiveLoopbackTest`, `web/tests/integration-browser.mjs`, emulator phone (3) and native (6); new DQA-016 |
| SP7.2 Reliability & Security | PASS — DEFERRED QA. Committed. No product code change. 26 findings, none Critical or High. | `backend/tests/test_security.py` (9 tests), `tools/production_like_check.py`, `tools/check_release_manifests.py`, runbook in `docs/runtime.md` |
| SP7.3 Release Candidate | Suggested PASS — DEFERRED QA (RC0). One bounded fix. | This handoff, [RC0 record](../release-rc0.md), consolidated register with new DQA-017 |

## SP7.3 decisions and changes

- **Fix:** the phone Connection URL field now sets `autoCorrectEnabled = false`. Without it, the keyboard could rewrite `/api/v1` to `/API/v1`, a case-sensitive route the app correctly refuses, which blocked enrollment. This matches the existing Wear field. The fix is in `ConnectionPane` in `android/mobile/src/main/kotlin/dev/lopix/daymote/mobile/DaymoteApp.kt`.
- **Emulator readiness:**
  - **Symptom:** on slow cold boots the API 37 guest refused the unchanged recorder test microphone access.
  - **Cause:** the guest's audio service received `PACKAGE_ADDED` late, so its permission cache was stale.
  - **Resolution:** the final gate ran from a scratch copy of the ignored local harness with `am wait-for-broadcast-idle` after the permission grant. The test itself was unchanged. Add that wait to `android/build/sp41-tools/run_sp42_emulator.ps1` before reuse. This is not deferred QA.
- **Audit:**
  - no stale DropI runtime reference; the only one is the intentional DropI-path refusal in `media_policy.py`;
  - no placeholder features or dead controls;
  - the package IDs, standalone Wear metadata, web manifest and shell-only worker cache are as specified.
- **Register:** grouped into finalization groups A–G with priorities. DQA-017 (branding, UX polish and synthetic portfolio material) is new. No ID was closed.

## Architecture added in SP7 (paths and symbols)

- **Integration harness.**
  - `backend/tests/test_integration.py`: `Backend` (a uvicorn subprocess of `backend.tests.ai_harness:app` on a free port, with a stripped `DAYMOTE_*` environment) and `IntegrationTest`.
  - `android/native/src/test/kotlin/dev/lopix/daymote/nativecapture/CrossClientLiveLoopbackTest.kt`: production `drainQueue`/`drainMedia` with per-device `ScopedQueue`.
  - `tools/kotlin_live_loopback.py`: issues extra credentials and checks `integration-output.json`.
  - `web/tests/integration-browser.mjs`: `verifyIntegration`.
- **Security and operations.**
  - `backend/tests/test_security.py`: `RouteMatrixTest`, with `MATRIX` checked against the registered routes, plus `StartupFailureTest`, `SnapshotRoundTripTest` and `FailurePathTest`.
  - `tools/production_like_check.py` and `tools/check_release_manifests.py`.
  - The "Production operation runbook" section in `docs/runtime.md`.
- **Unchanged core.** Backend: `auth.py`, `memory_api.py`, `media_api.py`, `media_storage.py`, `refinement_*`, `ai_provider.py`, `backup.py` and schema v8. Web: `web/src/` with `sw.js`. Android modules: `core`, `native`, `mobile` and `wear`. These are described in the [SP6 handoff](SP6_HANDOFF.md) and the contracts.

## Contracts, configuration and safe run commands

- **Contracts:**
  - [API](../api.md)
  - [Auth](../auth-contract.md)
  - [Memory](../memory-contract.md)
  - [Media](../media-contract.md)
  - [Client](../client-contract.md)
  - [Journal](../journal-contract.md)
  - [AI](../ai-contract.md)
  - [Runtime and runbook](../runtime.md)
  - [Storage maintenance](../storage-maintenance.md)
  - [Native setup](../native-setup.md)
- **Configuration:**
  - Variable names are in the RC0 record. Values belong only in the supervisor environment.
  - AI stays disabled: `DAYMOTE_AI_PROVIDER` is empty and no key exists anywhere.

Reproduction commands, run from the repository root with disposable data:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
$env:JAVA_HOME = "$PWD/android/build/sp41-tools/jdk-17.0.21.1+2"
$env:ANDROID_HOME = 'C:/Users/Berk/AppData/Local/Android/Sdk'
$env:ANDROID_USER_HOME = "$PWD/android/build/sp41-tools/android-user"
$env:GRADLE_USER_HOME = 'C:/Users/Berk/.gradle'
$g = 'C:/Users/Berk/.gradle/wrapper/dists/gradle-8.13-bin/5xuhj0ry160q40clulazy9h7d/gradle-8.13/bin/gradle.bat'
& $g -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun
& $g -p android --offline --no-daemon :mobile:assembleDebug :wear:assembleDebug :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest :mobile:processReleaseMainManifest :wear:processReleaseMainManifest :mobile:processDebugMainManifest :wear:processDebugMainManifest
& .\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $g -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --tests dev.lopix.daymote.nativecapture.CrossClientLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
.\.venv\Scripts\python.exe tools\check_release_manifests.py
.\.venv\Scripts\python.exe tools\production_like_check.py
# Emulator gate last, in its own shell (the script ends with `exit`), after adding the broadcast-idle wait:
pwsh -NoProfile -File android/build/sp41-tools/run_sp42_emulator.ps1
```

## Executed verification (SP7.3)

| Gate | Result |
| --- | --- |
| Backend | 131 tests OK |
| Web unit / typecheck and build | 24/24 / exit 0 |
| Browser integration | Exit 0, 35 PASS lines |
| Kotlin JVM (final, after the fix) | core 18, native 15, mobile 52, wear 8. 0 failures. 7 live-only skips, which ran in the live row. |
| Debug, test APKs and merged manifests | BUILD SUCCESSFUL. Both debug APKs pass `apksigner verify` with the private Daymote debug key. |
| Kotlin live loopback (final) | 7 tests, 0 skipped, 6 PASS lines |
| Release-manifest check | PASS |
| Production-like runtime | 10/10 PASS |
| Emulator (final) | Phone `OK (3 tests)`, native `OK (6 tests)`, 6 smoke PASS lines |

**Failures and reruns, in order.**

1. Emulator run 1 failed: the recorder was refused by the stale audio permission cache.
2. Run 2, with logcat capture, failed the same way. The diagnosis came from that logcat.
3. Run 3, with the readiness wait, passed both instrumentation suites. Its smoke then failed on the URL autocorrection defect.
4. After the fix, the Android gates and run 4 passed.

Backend, web and browser passed on their single run. Because they share no Android code, they were not repeated after the fix.

**Not run:**

- physical devices, by policy;
- Firefox and WebKit, whose binaries are unavailable;
- the Wear emulator, because no Wear AVD is installed;
- local Caddy TLS, because no binary exists and no global tools may be installed;
- the live AI provider, which has no approval or key;
- Git-history secret scanning and dependency advisory audits, which would need external services.

## Deferred QA and priorities

Inherited DQA-001–016 remain open, and DQA-017 is new. Manual QA Checkpoint 2 remains deferred to final QA after SP7.3. Checkpoint 3 is closed for desktop Chrome in an ordinary tab only.

| Priority | Groups and IDs |
| --- | --- |
| Critical for core release | A, Android phone: DQA-002, 010, 011, 012, Android parts of 008 and 009. B, browsers, PWA and iPhone: DQA-003, 004, browser parts of 008 and 009, and 015 when AI is enabled. C, cross-device: DQA-016. E, host, TLS, restore and signing: DQA-005, 006, 007. |
| Conditional | D, AI: DQA-014, then DQA-013. Required before AI is enabled or claimed. |
| Before public portfolio | F: DQA-017 |
| Optional, lower priority | G, Wear prototype: DQA-001 and the Wear part of DQA-016 |

[Cumulative register and finalization groups](../DEFERRED_QA_REGISTER.md#finalization-groups)

## Known limitations

- Wear is a bounded capture-only prototype.
- iPhone support is limited to verified Safari web capabilities, of which none are verified yet.
- Android has no AI actions.
- AI proposal state is per tab, with no client cancellation.
- Media is limited to the format allowlist, with no transcoding or resumable transport.
- The PWA icons are placeholders.
- SP7.2 low-severity items need proxy-side hardening: a login rate limit, `frame-ancestors` and HSTS.
- Debug APKs allow cleartext only for disposable local use.

## Dependencies

The pinned backend requirements, `web/package-lock.json`, and the Gradle version catalog and wrapper are unchanged in SP7. Versions are listed in the RC0 record. No dependency was added in SP7.3.

## Next-stage entry conditions (finalization, not a development phase)

1. The owner reviews and commits SP7.3. Verify the commit's parent is `4dcc334` and that its scope matches the inventory below.
2. Plan finalization separately from this handoff, from the register's groups. Physical checks use approved devices, an authorized host and synthetic content only.
3. Before any hosted run:
   - set up the approved host with TLS and proxy hardening (DQA-005);
   - perform a restore drill (DQA-007);
   - provision release signing keys outside the repository (DQA-006).
4. Keep AI disabled until DQA-014 is decided and DQA-013 passes with an authorized non-production key and spending approval.
5. Rerun the reproduction commands above on the final source before any release, and add the broadcast-idle wait to the local emulator harness first.

## Scope and policy carried forward

- **Approved V1 scope:**
  - Core: Android phone and responsive web.
  - Prototype: Wear OS, bounded.
  - iPhone: responsive web within verified browser capabilities.
  - Out of scope: smart glasses, generic file attachments, advanced watch audio, Tiles and complications, multi-user registration and native iOS.
- **Policy:**
  - No manual, physical or interactive user testing was performed during SP1–SP7, except the owner's own reported checkpoints recorded in the register.
  - Agents did not stage, commit, push, tag, deploy, sign or create external resources.

## Context transfer for finalization

Daymote is a single-owner capture and journal system. Its parts:

- **Backend:** FastAPI and SQLite schema v8 with a private, owner-bound media store.
- **Web:** a React PWA workspace with offline queues, media transport, and the Original and Refined journal with optional AI review.
- **Android phone:** a Compose app with text, dictation, photo, audio and video capture, a shared WorkManager outbox and journal reading and editing.
- **Wear:** a standalone capture-only prototype.

Evidence to date is automated:

- loopback HTTP, real SQLite and the private filesystem;
- headless Chrome;
- JVM fakes;
- an isolated offline API 37 phone emulator.

Real-world evidence is limited to the owner's desktop Chrome checkpoints. Start finalization from the [RC0 record](../release-rc0.md) and the [register](../DEFERRED_QA_REGISTER.md).

## SP7.3 changed-file inventory

The working tree has 2 modified and 3 new files. The index is empty.

| Scope | Files |
| --- | --- |
| Android (bounded fix) | `android/mobile/src/main/kotlin/dev/lopix/daymote/mobile/DaymoteApp.kt` |
| Documentation | `docs/DEFERRED_QA_REGISTER.md`, `docs/release-rc0.md` (new), `docs/handoffs/SP7_HANDOFF.md` (new) |
