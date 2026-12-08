# Daymote runtime and product isolation

SP1.2 gives the imported capture foundation its own configuration and storage. SP2.3 added the canonical [Memory API](api.md). Since SP2.4, web, phone and standalone Wear clients use only that API as described in the [client contract](client-contract.md). Use a dedicated Daymote origin and credentials. The [DropI reference tree](reference/dropi/README.md) documents the predecessor for provenance.

## Local defaults

| Purpose | Address |
| --- | --- |
| FastAPI via `python -m backend.run` | `http://127.0.0.1:18470` |
| Vite development server | `http://127.0.0.1:18471` |
| Production build preview | `http://127.0.0.1:18472` |
| Disposable browser-test API | `http://127.0.0.1:18473` |
| Disposable browser-test preview | `http://127.0.0.1:18474` |

SP1.2 checked that all five loopback ports could be bound simultaneously. Vite uses strict ports, and the backend and browser harness fail if their selected ports are occupied. The development server and production preview forward `/health` and `/api/v1` to the local API. `DAYMOTE_API_PROXY_TARGET` overrides the Vite target when needed. `DAYMOTE_TEST_API_PORT` and `DAYMOTE_TEST_BROWSER` optionally select the disposable test API port and browser executable.

## Configuration and commands

Supply the [environment template](../.env.example) values through the Daymote process environment. Generate a fresh private `DAYMOTE_OWNER_SECRET` and issue separate tokens with the local administrator commands. See the [authentication contract](auth-contract.md) for enrollment, revocation, rotation and isolated SP1 database migration. The documented local setup uses Python 3.12, Node 22.12 or newer, and the pinned dependency files. The Android build declares JDK 17 toolchains, Gradle 8.13, SDK 35, and separate phone and Wear app modules.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
```

- `DAYMOTE_DB_PATH` defaults to `./data/daymote.sqlite3` relative to the API process. Use dedicated private storage for each Daymote environment. For isolated checks use a fresh temporary absolute path.
- `DAYMOTE_JOURNAL_ZONE` defaults to `Europe/Istanbul`. Use a valid IANA zone name. Python uses `zoneinfo` with pinned `tzdata` as fallback on Windows. The SQLite migration and journal rules are in the [memory contract](memory-contract.md).
- `DAYMOTE_MEDIA_ROOT` selects the private directory for original media. It defaults to a directory beside the database named after it, such as `./data/daymote-media`. Startup refuses public, source, linked, predecessor-named, shared or foreign roots. `DAYMOTE_MEDIA_QUOTA_BYTES` (default 2 GiB) and `DAYMOTE_MEDIA_STAGING_QUOTA_BYTES` (default 512 MiB) bound stored and in-progress bytes. Startup reconciles interrupted uploads. See the [media contract](media-contract.md).
- `DAYMOTE_AI_PROVIDER`, `DAYMOTE_AI_MODEL`, `DAYMOTE_AI_API_KEY`, `DAYMOTE_AI_TIMEOUT_SECONDS` and `DAYMOTE_AI_ENDPOINT` configure the optional server-side AI editor. Leave `DAYMOTE_AI_PROVIDER` empty to keep it disabled. Missing or invalid values disable refinement without blocking startup and are logged by name only. Keep the key in the process environment only, never in files, logs or client builds. The provider and data-policy gates are in the [AI contract](ai-contract.md).
- `DAYMOTE_ENABLE_CAPTURE_BRIDGE` is retired in SP2.4 and ignored. The `/api/v1/captures` routes no longer exist.
- `DAYMOTE_SECURE_COOKIE` defaults to `true` and requires an explicit HTTPS `DAYMOTE_WEB_ORIGIN`. For disposable loopback HTTP, set it to `false` and use the exact web address from the table. The development origin is the default in that mode. Set the exact preview origin for preview use.
- From the repository root, start the configured API with `.\.venv\Scripts\python.exe -m backend.run`. Start Vite with `npm.cmd --prefix web run dev`. For the production build use `npm.cmd --prefix web run build`, followed by `npm.cmd --prefix web run preview`. `npm.cmd --prefix web run test:diary` runs the living-diary browser check against a disposable API and the production preview on the two disposable ports; see [UX.1](ux1-living-diary.md) and [UX.2](ux2-final-polish.md).
- The explicit `backend.run --lan-debug <private-IPv4> --lan-provision <phone|capture>` mode listens on port `18470`, issues one disposable token and uses temporary SQLite. Only debug Android manifests allow cleartext. Release Android provisioning requires HTTPS. Normal API startup binds to loopback.

For an authorized hosted installation, terminate TLS on the dedicated Daymote origin and serve only `web/dist`. Keep proxy limits consistent with the API: at most 256 KiB for request bodies in general and 80 MiB for `PUT /api/v1/memories/*/assets/*/content`, with request-body read and upstream timeouts of at least 10 minutes on that path (the API's own upload deadline), and normal short timeouts elsewhere. When AI refinement is enabled, give `POST /api/v1/memories/*/refinements` an upstream timeout of at least twice `DAYMOTE_AI_TIMEOUT_SECONDS` plus 10 seconds. Stream request and response bodies instead of buffering them, and pass `Range` through unchanged. A Caddy sketch, not deployed or verified:

```text
@media path_regexp media ^/api/v1/memories/[^/]+/assets/[^/]+/content$
handle @media {
    request_body { max_size 80MB }
    reverse_proxy 127.0.0.1:18470 { flush_interval -1 transport http { read_timeout 11m write_timeout 11m } }
}
handle /api/v1/* {
    request_body { max_size 256KB }
    reverse_proxy 127.0.0.1:18470
}
```

The API process stays single-worker with its own body limits. Proxy `/health` and `/api/v1` to the supervised loopback API. Keep credentials, database storage, the media root and backups outside the web root. The API holds an exclusive database sidecar lock and an exclusive lock on the media marker through shutdown. Keep both lock paths stable. Stop the API before taking a coordinated SQLite and originals snapshot or running explicit reconciliation. [Storage maintenance and restore](storage-maintenance.md) · [Deferred QA](DEFERRED_QA_REGISTER.md)

## Production operation runbook

SP7.2 consolidates the hosted-operation steps. Nothing here has been deployed. TLS, the proxy and the host supervisor remain DQA-005. The [security baseline](security-baseline.md) records the review behind these rules.

**Environment.** Set these in the supervisor's process environment, never in a tracked file or a client build. Placeholders only:

```text
DAYMOTE_DB_PATH=<private-volume>/daymote/daymote.sqlite3
DAYMOTE_MEDIA_ROOT=<private-volume>/daymote/daymote-media
DAYMOTE_OWNER_SECRET=<43–128 URL-safe characters from a CSPRNG>
DAYMOTE_SECURE_COOKIE=true
DAYMOTE_WEB_ORIGIN=https://<dedicated-daymote-host>
DAYMOTE_JOURNAL_ZONE=<IANA zone>
DAYMOTE_MEDIA_QUOTA_BYTES=<bytes, at least 167772160>
DAYMOTE_MEDIA_STAGING_QUOTA_BYTES=<bytes, at least 83886080>
DAYMOTE_AI_PROVIDER=        # empty keeps AI disabled until DQA-014 is approved
```

**Build and start.**

1. Build `web/dist` with `npm.cmd --prefix web ci` and `npm.cmd --prefix web run build`.
2. Install the pinned Python requirements into a dedicated virtual environment.
3. Have the supervisor run `python -m backend.run` from the repository root as an unprivileged service account. It binds `127.0.0.1:18470` with one worker, no access log, and trusts forwarded headers only from `127.0.0.1`.
4. Run exactly one API process per store. A second process exits with "Daymote storage is in use".

**Same-origin proxy boundary.**

- Terminate TLS for the one dedicated origin.
- Serve `web/dist` and proxy only `/health` and `/api/v1/*` to the loopback API. Apply the body limits and timeouts above.
- Never publish the API port, the database, the media root or backups.
- The API adds no CORS. Do not add CORS at the proxy.
- Add browser security headers and a login rate limit at the proxy. They are unverified starting points to check on the host, for example:

```text
header {
    Strict-Transport-Security "max-age=31536000"
    Content-Security-Policy "frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
    X-Content-Type-Options nosniff
    Referrer-Policy no-referrer
}
```

Caddy's standard build has no rate limiter. Use a vetted module or the host firewall for `POST /api/v1/auth/login`.

**Private volume and disk.**

- Put the database, its journal and lock sidecars and the media root on one private local volume. Restrict ACLs to the service account.
- Use volume encryption according to the host decision (DQA-005, DQA-007).
- Keep free space for:
  - the media quota;
  - the staging quota;
  - the 64 MiB reserve the API enforces;
  - SQLite working space;
  - at least two verified snapshot pairs.
- When space runs low, uploads fail with `507 insufficient_storage` or `quota_exceeded`. The memory stays Pending on the client. None of these failures marks a record ready.

**Backup and restore.**

- Stop the API and pause the supervisor's automatic restart.
- Run `backend.backup reconcile`, `create` and `verify` with explicit paths.
- Restore only into a fresh separate directory, then verify it. See [storage maintenance](storage-maintenance.md).
- Never restore over a live store.
- A snapshot is a point-in-time copy: deleting live data does not remove it from earlier snapshots. Dispose of old snapshots according to the host retention policy.

**Provisioning.**

- With the API running or stopped, `python -m backend.admin --db <path> issue-device phone|capture --days <1–365>` prints a token once to private stdout. Transfer it to the device directly.
- `list-devices` shows IDs, roles, expiries and revocations only.
- `revoke-device <id>` takes effect on the next request.
- To rotate the owner secret, stop the API, replace the secret and restart. Earlier browser sessions become invalid.

**Log hygiene.**

- The API logs counts, variable names and exception type names, never secrets, tokens, text or filenames.
- Keep it that way at the proxy:
  - disable request-body logging;
  - do not log `Authorization` or `Cookie` headers;
  - set a short retention for access logs, whose paths contain only UUIDs.

**Startup failures.** Each of these exits before serving, and the stored file is unchanged:

- an unsupported or newer schema;
- an incomplete schema;
- a file that is not a database;
- a read-only database;
- an unusable or unsafe media root;
- invalid quotas, origin, cookie mode or owner secret.

Fix the configuration or restore from a verified snapshot. Do not edit the SQLite file by hand. Invalid AI settings only disable AI and are logged by variable name.

**Restart.** A forced stop is safe. The next start does three things:

- reconciles interrupted uploads;
- marks unfinished AI requests as interrupted, without repeating them;
- keeps device tokens and unexpired owner sessions.

Ready-original integrity problems are logged as counts at startup and fail the affected media request with `original_unavailable`.

**Development and production differ in:**

- loopback HTTP (`DAYMOTE_SECURE_COOKIE=false` with a loopback origin);
- the Vite proxy;
- `--lan-debug`, which uses temporary data and a one-hour token.

These are for disposable local use only.

**Debug and release APKs.**

- Debug APKs allow cleartext only to loopback or private IPv4 addresses and are debuggable. Use them only with disposable local backends.
- Release builds deny cleartext, debugging and backup. `tools/check_release_manifests.py` checks the merged release manifests after `:mobile:processReleaseMainManifest :wear:processReleaseMainManifest :mobile:processDebugMainManifest :wear:processDebugMainManifest`.
- Release signing is DQA-006.

**Local production-like check.** `.\.venv\Scripts\python.exe tools\production_like_check.py` runs the real entry point on port 18470 with a temporary store and generated synthetic credentials. It checks:

- Secure cookie attributes and refusal of another origin;
- the CLI token flow;
- the single-process lock;
- a forced stop and restart;
- owner-secret rotation;
- that output contains no secrets.

It uses no TLS and contacts no external host.

## Android builds

Point `JAVA_HOME` at a JDK 17 installation and `ANDROID_HOME` at the SDK with platform 35. From `android/`, use `./gradlew.bat :mobile:assembleDebug :wear:assembleDebug` on Windows. The modules produce independent debug packages under their respective `build/outputs/apk/debug/` directories. Both clients start without a configured API destination. Connection provisioning uses the authorized Daymote HTTPS API URL ending in `/api/v1` and the app's scoped device token.

[APK paths, native provisioning and Checkpoint 2](native-setup.md)

## Baseline verification

SP1.3 verified these installed or resolved versions against `backend/requirements.txt`, `web/package-lock.json`, the Gradle wrapper and the Android version catalog.

| Layer | Verified versions |
| --- | --- |
| Backend | Python 3.12.10, SQLite 3.49.1, FastAPI 0.165.0, Uvicorn 0.54.0, HTTPX2 2.16.2 |
| Web | Node 26.13.1, npm 11.20.0, React and React DOM 19.3.1, Vite 8.4.0, TypeScript 5.9.3, Playwright Core 1.62.1, Chrome 158.0.8127.89 |
| Android | Microsoft OpenJDK 17.0.21.1+2, Gradle 8.13, Android Gradle Plugin 8.13.2, project Kotlin plugin 2.2.21, SDK platform and Build Tools 35 / 35.0.0. APK metadata confirmed minSdk 31 and targetSdk 35. |

Run the backend and web checks from the repository root. The backend run includes the SP7.1 cross-client integration test (`backend/tests/test_integration.py`). It starts `backend.tests.ai_harness:app` as a subprocess on a free loopback port with a temporary database, media root and credentials. It exercises every scenario over real sockets and briefly writes about 160 MiB of synthetic media to reach the configured minimum quota. It never reads `DAYMOTE_*` values from the calling environment. The browser suite requires both browser-test loopback ports to be free and the production build to exist. It starts and shuts down its own API and preview, using a temporary SQLite database, generated credentials and a headless Chromium profile.

SP7.2 adds `backend/tests/test_security.py` to the backend run. It covers the full route authorization matrix, CORS and private error bodies, fail-closed startup, a snapshot restore into a fresh path with two restarts, disk-full during an HTTP upload, a dense day and log redaction. It prints one `OBSERVED dense day` timing line, which is an observation and not a threshold. `tools/production_like_check.py` and `tools/check_release_manifests.py` are separate local checks. See the [security baseline](security-baseline.md).

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
```

The browser suite covers the web workspace, universal capture and the existing media transport through the preview proxy and an isolated API and media directory. It uses synthetic pre-SP2.4 IndexedDB rows, real signed cursors, exact PNG/WAV/MP4 fixtures, mocked recorder failures and a native recorder fed from a generated browser stream. It injects selected storage and HTTP failures and checks the mixed-media journal at 360, 390, 768, 1024 and 1440 CSS pixels. The production browser gate drives synthetic paste and drop, authenticated download, native ranged playback, worker-disabled fallback, and simulated safe-area and reduced-motion behavior. It writes ignored workspace screenshots under `web/build/sp5.1/` and layout and confirmation screenshots under `web/build/sp5.4/`. Its final SP6.3 phase restarts the disposable API from the test-only `backend.tests.ai_harness:app`, which keeps the production app and real provider adapter but answers from a scripted in-process transport. It drives AI review, writes screenshots under `web/build/sp6.3/` and makes no external call. Before that restart, the SP7.1 cross-client phase (`web/tests/integration-browser.mjs`) combines a web UI capture with raw-HTTP phone and capture-only fixtures on one day. It writes ignored screenshots under `web/build/sp7.1/`. Never use the harness for a real installation. Native audio and video streaming requires the active production service worker.

The Kotlin live loopback check starts its own disposable API on `127.0.0.1:18475` (override with `DAYMOTE_LIVE_PORT`) and runs the text and media HTTP contract tests. It also runs the phone media chain: `MediaCaptureLiveTest` drives the real `MediaCapture` and review store with a synthetic camera photo, recording, camera video and an imported WAV of unknown size, and records what the outbox contract receives. `MediaLiveLoopbackTest` then stages those drafts with the shared `MediaFiles`, drains them with `drainMedia` to the disposable API, and the driver checks the stored rows and original bytes as the owner. Keep the two tests in this order. `LiveLoopbackTest` also reads finalized originals with range requests and deletes a memory with the phone credential, which the driver confirms as the owner. SQLite persistence and WorkManager are covered by the native instrumentation suite. SP7.1 adds `CrossClientLiveLoopbackTest`. It runs the production native text and media drains with the shared Kotlin client against the same API, using an independent phone, revoked, expired, replacement and foreign-owner credentials and an unused destination URL. The driver requires its output and checks the owner's day afterwards. Configure `JAVA_HOME` and `ANDROID_HOME` first and pass the Gradle command after the script. The [integration verification report](integration-verification.md) records the SP7.1 run.

```powershell
.\.venv\Scripts\python.exe tools\kotlin_live_loopback.py .\android\gradlew.bat -p android :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --tests dev.lopix.daymote.nativecapture.CrossClientLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
```

Run the Android commands from `android/` with the SDK and pinned Gradle distribution available. Use a private Android user directory when generating debug signing material for a disposable run. Add `--offline` when the pinned artifacts are already cached.

```powershell
.\gradlew.bat :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun
.\gradlew.bat :mobile:assembleDebug :wear:assembleDebug :mobile:processReleaseMainManifest :wear:processReleaseMainManifest
.\gradlew.bat :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest
```

The phone instrumentation APK checks the capture FileProvider scope (photo and video outputs only) and manifest permissions, the photo and video camera intents, platform validation of the photo, audio and video fixtures, and a short recording on an emulator. Its recorder test refuses to run outside an emulator. Run it only on a disposable AVD started with `-audio none` and without `-allow-host-audio`, so the guest microphone is silent and no host audio device is opened.

From the repository root, the generated APKs are `android/mobile/build/outputs/apk/debug/mobile-debug.apk`, `android/wear/build/outputs/apk/debug/wear-debug.apk` and `android/native/build/outputs/apk/androidTest/debug/native-debug-androidTest.apk`. SP1.3 verified both app APKs with Build Tools 35.0.0 `apksigner verify` and `aapt2 dump badging`. The debug builds packaged `libandroidx.graphics.path.so` unstripped. Connected instrumentation is limited to a verified disposable emulator with explicit ADB targeting. See the [SP1 handoff](handoffs/SP1_HANDOFF.md) for test evidence and remaining QA.

## Identity and storage boundaries

| Surface | Daymote identifiers |
| --- | --- |
| Backend | `DAYMOTE_*`, `data/daymote.sqlite3`, `data/daymote-media` with its `.daymote-media` owner marker, `daymote_session`, `daymote-csrf-v1` |
| Web | `daymote-web`, PWA ID `/daymote`, `daymote-shell-*`, `daymote.pending` (IndexedDB v3 with `memories`, `quarantine`, `mediaJobs`, `mediaBlobs` and `mediaAcknowledgements`), `daymote.session`, `daymote.activeSession`, versioned origin and owner queue key |
| Android | `dev.lopix.daymote.mobile`, `dev.lopix.daymote.wear`, `dev.lopix.daymote.core`, `dev.lopix.daymote.nativecapture` |
| Native state | `daymote-outbox` and `daymote-media-outbox` WorkManager queues, `daymote_outbox.db` (SQLite v3 adds `media_jobs` and `media_acknowledgement`), `noBackupFilesDir/daymote_outbox.db.media` for queued originals, `daymote_connection`, per-app `daymote.*.connection` Keystore aliases, `daymote_capture` preferences, `daymote_thought` Wear input key, `DaymoteSync` debug tag |

The repository search found no competing application ID declarations. Phone and Wear keep separate app data and use fresh enrollment. Pending data uses the Daymote destination and stable owner ID. The temporary PWA icons and inline mark are Daymote placeholders.
