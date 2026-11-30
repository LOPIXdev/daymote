# DayMote — DropI Technical Foundation Handoff

**Date:** 2026-11-30  
**Source:** DropI v0.1 post-RC / SF.4  
**Destination:** DayMote, independent personal memory and journal application  
**Status:** Foundation ready for reuse; source technical regression PASS; physical acceptance and final release HOLD.  
**Purpose:** Give the DayMote planning/development session enough context to reuse a working foundation instead of redesigning it from zero. This is a handoff, not a frozen DayMote product specification.

---

## 1. Product direction and reuse boundary

DropI captures fleeting thoughts with minimal friction. DayMote captures moments of lived experience: typed notes, spoken memories, photos and videos, in one private chronological pool. At the end of the day, AI may turn these memories into a coherent journal while the user can still see their original, unmodified memories. Both projects should support capturing from the device already in the user's hand, including a standalone watch.

### Shared foundation

- One private source of truth; fast capture before organization.
- Capture timestamps independent of upload times; persistent IDs; original content separate from edited/derived content.
- Web/PWA, Android phone, Wear OS and iPhone/Shortcuts surfaces; Windows through web/PWA.
- Authenticated API, SQLite metadata persistence, local-first durable pending queues and safe retry.
- English UI/code/docs as the inherited development convention, with Turkish/English dictation support where the installed recognizer permits it.
- A small, maintainable, app-specific system, developed with Codex in bounded steps. No shared cross-product runtime or framework is needed.

### What changes for DayMote

| Area | DropI | DayMote direction (not implemented) |
|---|---|---|
| Main object | Thought / capture | Memory / moment, possibly multiple attachments |
| Capture media | Typed text or speech transcript | Text, original audio where desired, photos and video |
| Organization | Chronological Inbox, 10-minute micro-sessions | Daily timeline and journal; day boundaries explicitly defined |
| Editing | Display text separate from raw text | Original media/text plus editable notes and AI-derived journal |
| AI | None | End-of-day journal generation from selected memories |
| Visual identity | DropI thought capture UI | Independent DayMote identity and experience |
| Data/runtime | DropI-private | Separate DayMote database, files, credentials, origin and app IDs |

Do not add DayMote features to DropI. Do not reuse DropI's private data or production credentials. Reuse source code, tests, documentation and proven engineering principles. Visual differentiation is not a substitute for independent product semantics.

## 2. Verified source snapshot and evidence

- GitHub: https://github.com/LOPIXdev/dropI
- Original Windows workspace: `C:\lopix\dropI`; branch `main`.
- **Pinned reusable snapshot:** `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` — `SF.4 - Finalize regression verification and release readiness`.
- Verified through the GitHub connector during this handoff: `main` was one commit ahead of `35f2e246a61807cdbf9de3f79559fbd5cb651dc8`; the only changed file in that comparison was `docs/release-v0.1.md` (+31/-6). Commit link: https://github.com/LOPIXdev/dropI/commit/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb
- Source documentation and manifests at this exact revision were read for this handoff. Test execution figures and local-device observations come from the committed release record and the user's Codex reports; tests were not rerun for this handoff. No full line-by-line repository/security/history audit is claimed.
- Earlier sequence: S3.4 `58244a9`, S4.1 `3e7f8a3`, S4.2 `ac7c678`, S4.3 `3ac06bd`, SF.1 `d83d17c`, SF.2 `50b7942`, SF.3 `35f2e24`, SF.4 pinned above. S0.1–S4.3 comprises 13 implementation steps; SF.1–SF.4 comprises four targeted fix/verification steps.

### SF.4 regression baseline (reported and committed)

| Check | Result |
|---|---|
| Backend unittest discovery | 13 tests PASS, temporary SQLite |
| Web unit tests | 4 PASS |
| TypeScript, production web build | PASS |
| Chromium browser integration | PASS, disposable loopback API on 8021 during SF.4 |
| Kotlin JVM tests | 30 PASS: core 6, shared native 5, mobile 14, Wear 5 |
| Native instrumentation | 3 PASS, fresh API 37 emulator |
| Mobile and Wear debug APK builds | PASS; both debug signatures verified |
| Merged release manifests | Cleartext disabled; Wear standalone support |
| Targeted tracked-file security check | No tracked credentials, signing material, DBs or release artifacts found by Codex; not a history-wide audit |
| Earlier S4.3 TLS | Caddy 2.11.9, loopback with explicitly trusted disposable CA; not publicly trusted production TLS |
| Actual production readiness | HOLD: physical devices, public HTTPS, signed distribution |

There are 50 counted final automated tests (13 + 4 + 30 + 3), plus browser integration and build checks. This is not a claim of 50 physical tests or that DayMote will inherit passing tests after changing contracts. Retest the imported baseline and every affected extension.

## 3. Architecture and source map

```mermaid
flowchart LR
  W[Web / Windows / iPhone PWA] -->|Same origin, session + CSRF| A[FastAPI /api/v1]
  M[Android phone] -->|Bearer HTTPS| A
  R[Standalone Wear OS] -->|Bearer HTTPS| A
  S[Apple Shortcuts] -->|Bearer HTTPS| A
  A --> D[(Private SQLite)]
  M --- Q1[(Native SQLite outbox)]
  R --- Q2[(Separate watch outbox)]
  W --- Q3[(IndexedDB pending queue)]
  S --- Q4[(Local pending JSON files)]
```

The existing system has one API and one private server DB. Android and Wear share Kotlin libraries, not an installed phone relay. Web UI and API use the same origin in production. Caddy serves public shell assets and proxies API/health to a supervised loopback process. Pending storage is client-local; synced server records are authoritative. No AI backend, media store, native iOS app, native Windows app, Redis, background server job platform or multi-user framework exists in DropI.

| Path | Responsibility and reuse |
|---|---|
| `README.md`, `AGENTS.md`, `.env.example`, `.gitignore` | Setup, development rules, safe config, ignored private artifacts. Adapt brand/product restrictions to DayMote. |
| `backend/`, `backend/main.py`, `backend/run.py`, `backend/requirements.txt`, `backend/tests/` | FastAPI, startup/runtime, pinned dependencies, SQLite/auth and regression suite. Discover exact internal file map in local checkout. |
| `web/`, `web/package.json`, `web/tests/browser.mjs`, `web/scripts/build-worker.mjs` | React/TS/Vite UI, browser integration, production service worker generation, offline queue. Keep architecture; replace capture/timeline visual UX. |
| `android/settings.gradle.kts`, `android/gradle/libs.versions.toml` | One Gradle project with `:core`, `:native`, `:mobile`, `:wear`; pinned versions. |
| `android/core/` | Kotlin JVM models, serialization, OkHttp bearer API; no Android UI. |
| `android/native/` | Shared Android library (namespace `dev.lopix.dropi.nativecapture`): Keystore-backed provisioning, SQLite outbox, WorkManager. |
| `android/mobile/` | Phone app `dev.lopix.dropi.mobile`, Jetpack Compose, capture and Inbox, Android speech adapter. |
| `android/wear/` | Watch app `dev.lopix.dropi.wear`, Compose for Wear OS, standalone launcher, delegated system speech, review and pending status. |
| `shortcuts/README.md` | Exact manually constructed DropI Text/Voice recipes; not an installed or verified Shortcut binary. |
| `docs/api.md`, `docs/runtime.md`, `docs/web.md`, `docs/android.md` | Operational contracts and device procedures, directly read from pinned revision. |
| `docs/s4.2-verification.md`, `docs/release-v0.1.md`, `docs/handoffs/F3-HANDOFF.md` | Evidence and historical handoff; SF.4 release file is authoritative for current gates, earlier handoff is historical. |

Important source files reported by SF fixes (locate and inspect exact paths after import):

- Mobile: `android/mobile/src/main/kotlin/dev/lopix/dropi/mobile/{AndroidSpeech.kt,CaptureState.kt,DropIApp.kt,MainActivity.kt,MobileWorkspace.kt}`.
- Mobile regression: `android/mobile/src/test/kotlin/dev/lopix/dropi/mobile/MobileWorkspaceTest.kt`.
- Shared/native and Wear: `NativeRuntime.kt`, `WatchWorkspace.kt`, `ManualRetryTest.kt`, `WatchWorkspaceTest.kt` (reported names; use `git ls-files` to resolve exact paths).
- Web: `web/tests/browser.mjs`.

## 4. Existing toolchain and reproducible baseline

These are the pinned **source snapshot** values, not recommendations to upgrade to the latest versions. Keep the compatible lockfiles and wrapper initially.

| Layer | Source setup |
|---|---|
| Backend | Python 3.12; FastAPI 0.165.0; Uvicorn 0.54.0; pinned `backend/requirements.txt`; SQLite |
| Web | Node >=22.12; React/React DOM 19.3.1; TypeScript 5.9.3; Vite 8.4.0; Playwright-core 1.62.1; npm lockfile |
| Android | JDK 17; Gradle 8.13; AGP 8.13.2; Kotlin 2.2.21; Compose + Wear Compose via version catalog |
| SDK | minSdk 31, compileSdk 35, targetSdk 35; Build Tools 35.0.0; Platform Tools |
| Proxy | Caddy example in `docs/runtime.md`; loopback TLS checked historically with 2.11.9 |

From a clean source-only copy (PowerShell, repository root), before product changes if practical:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
```

Set `JAVA_HOME` and `ANDROID_HOME` to installed directories; from `android/`:

```powershell
.\gradlew.bat :core:test :native:testDebugUnitTest :mobile:testDebugUnitTest :wear:testDebugUnitTest :mobile:assembleDebug :wear:assembleDebug
# Only with an explicitly selected emulator/device available:
.\gradlew.bat :native:connectedDebugAndroidTest
.\gradlew.bat :mobile:processReleaseMainManifest :wear:processReleaseMainManifest
```

Source debug APK locations: `android/mobile/build/outputs/apk/debug/mobile-debug.apk` and `android/wear/build/outputs/apk/debug/wear-debug.apk`. Do not install these as DayMote; build distinct DayMote app IDs after rebranding. `apksigner verify` is a debug integrity check, not production signing.

Original local defaults: backend 8000, Vite 5173, preview 4173. Existing DropI acceptance used backend 8019 / frontend 5181; final browser suite used 8021 for its disposable API. DayMote must choose unused ports and update proxy/test configuration consistently, not bind an already-running DropI service. Inspect actual runtime and Vite options rather than assuming every port is configurable in the same way.

## 5. Existing API, persistence and security contracts

The authoritative contract is `docs/api.md` at the pinned SHA. Keep it as the compatibility baseline until a DayMote-specific schema is agreed.

### Capture record

| Field | Existing behavior |
|---|---|
| `id` | Client UUID, stable across retries; canonicalized by API |
| `raw_text` | Original typed text or first final speech transcript, immutable until explicit deletion |
| `text` | Editable display/review text, defaults to raw |
| `captured_at` | Capture-start time, timezone-aware ISO 8601, normalized to UTC |
| `received_at` | Server first successful insert timestamp, unchanged on retry/edit |
| `source` | `web`, `android`, `wear`, `ios_shortcut`, `windows` |
| `input_type` | `text`, `voice` (not a binary media type) |

`raw_text` and `text`: 1–10,000 Unicode characters, at least one non-whitespace character; whitespace, Unicode and line breaks preserved. Request body limit 262,144 bytes. UTC responses use six fractional digits. Sort newest captured time first, canonical UUID ascending on ties. Display zone Europe/Istanbul; >10 minutes between adjacent captures starts a new micro-session, exactly ten stays together. **Do not assume DayMote must use micro-sessions; daily grouping is a new product decision.**

| Route | Contract |
|---|---|
| `GET /health` | Public health 200, `{"status":"ok"}` |
| `POST /api/v1/auth/login` | Owner credential, CSRF token and session cookie |
| `POST /api/v1/auth/logout` | CSRF/origin protected, revokes session, 204 |
| `POST /api/v1/captures` | 201 new; 200 identical replay returns current edited record; 409 conflict/deleted |
| `GET /api/v1/captures` | Authenticated list, 200 array |
| `PATCH /api/v1/captures/{id}` | Only `text`, 200 or 404 |
| `DELETE /api/v1/captures/{id}` | 204 idempotent; deletes content, retains ID-only tombstone even for delete before create |

Replay uses the original create payload, including initial reviewed text, not later edits. UUID spellings and equivalent timestamp offsets canonicalize; whitespace remains significant. A timeout after server commit must retry with the same UUID/payload; do not duplicate or reset edited text. `409 capture_id_conflict` and `409 capture_deleted` are terminal for the queued create. Other important statuses: 401 unauthorized, 403 origin/CSRF, 413 size, 415 media type where applicable, 422 invalid request. Don't convert errors into success states.

### Auth and privacy

- Single owner; separate high-entropy owner secret and device bearer token (43–128 URL-safe chars, generated using `secrets.token_urlsafe(32)`); fail startup on invalid/missing credentials. No public registration or multi-tenant assumptions.
- Cookie `dropi_session`: host-only, HttpOnly, SameSite=Strict, Path `/api/v1`, Secure in HTTPS, 12h lifetime. Cookie-authenticated writes require exact configured Origin and `X-CSRF-Token`. No permissive CORS. Bearer header selects bearer auth. Web uses relative URLs and CSRF token in tab sessionStorage.
- Config: `DROPI_OWNER_SECRET`, `DROPI_DEVICE_TOKEN`, `DROPI_DB_PATH`, `DROPI_SECURE_COOKIE`, `DROPI_WEB_ORIGIN`; LAN debug uses `DROPI_LAN_DEVICE_TOKEN`; proxy docs use `DROPI_HOST`, `DROPI_WEB_ROOT`; inspect additional dev/test names before renaming.
- Original DB defaults to `./data/dropi.sqlite3`, schema version 1, private persistent directory, one supervised backend worker. Production requires HTTPS. Use separate DayMote database, credentials, cookie names, origins and local stores. Never point DayMote at DropI's API or SQLite, even for initial testing.
- Owner credential rotation invalidates web sessions; device token rotation applies on restart and changes native queue scope. A previously disclosed disposable test token must not be reused or copied into DayMote. Revoke if still reachable; don't include it in logs, source, prompts or screenshots.
- Caddy serves only `web/dist`, proxies `/health` and `/api/v1`, preserves no-store private API semantics; no personal files in public assets. Private backup/restore uses SQLite backup API; DayMote media will need coordinated backup too.

## 6. Offline reliability and device-specific capture

### Native shared foundation (`:core` + `:native`)

- Each installed app has its own SQLite outbox and encrypted token provisioned with a device-local Android Keystore key. Save commits accepted payload before network submission/Pending feedback. Scope is canonical API URL plus token; changing scheme/host/port/token does not migrate queued data. Do not replay an old scope against another owner or server.
- Stable UUID, timestamps and original create payload persist through restart. A valid acknowledgement removes the local payload; only last ack ID remains for that scope. Retry uses unique WorkManager work, network constraint and exponential backoff; app opening reconciles unscheduled work. Authorization pauses and terminal failures stay actionable. A force-stopped Android app must be relaunched before expecting background work.
- Explicit retry now replaces delayed unique work after the active drain releases its lock. This bypasses prior backoff but does not bypass OS network constraints. `Retry queued` is only scheduling; `Synced` requires server acknowledgement. Background delivery can be deferred by Doze, battery policy or network validation.
- Debug-only `DropISync` log tag emits scheduling, worker-start and HTTP/exception metadata (no token/content). Preserve safe diagnostics under a DayMote-specific tag.

### Mobile speech (SF.1)

- Android system recognizer, no DropI-owned STT backend, no audio recording/archive. Selected language persists: English (US) `en-US`, Turkish `tr-TR`, System default (omit `EXTRA_LANGUAGE`). Installed provider can ignore tags or end listening early.
- First final transcript is raw; display may be reviewed/edited. `Continue speaking` appends later final segments to current edited draft; keeps the first transcript verbatim, same UUID and captured time until Save/Clear. Partials, cancellation, empty results and stale/duplicate callbacks do not replace accepted draft. Save once.
- Removed 30-second app cutoff; no 3-second app cutoff found. The Redmi had a roughly 3-second round and poor Turkish recognition before the fix; new physical behavior remains unverified.
- For DayMote, retaining complete original audio and full segment transcripts is a different requirement from DropI's first-final contract. Design this explicitly before changing raw semantics; don't represent subsequent speech as AI or overwrite original recordings.

### Wear OS

- Standalone round-screen app, direct API; system one-shot speech review + keyboard fallback. On physical Watch8 Turkish recognition, review and Pending were observed. Direct server acknowledgement was not attributed to Watch8 in the original test. SF.1 did not change Wear one-shot recognition.
- Home double-press launch can be assigned through Samsung settings if available; no hardware interception. Offline voice depends on actual recognizer support, distinct from offline persistence.
- Wireless ADB is development-only and repeatedly disconnected in manual testing. Pairing and connection ports differ. ADB reverse listing and PC health are not proof of watch HTTP reachability. Blank `toybox nc` output and filtered logcat showing WorkManager initialization were inconclusive. Do not carry ADB reverse as a production dependency.

### Web/PWA

- First keystroke allocates ID/time; Save or Ctrl/Cmd+Enter persists exact text in IndexedDB before sending. Keyboard dictation is `web`/`text`, not native voice input.
- Scoped to browser origin + owner credential fingerprint. Logout locks and preserves queue. Same owner credential recovers rows; clear storage, eviction, private browsing may lose local state. Synced records kept in memory; no shared caching of private API responses. CSRF/session marker in sessionStorage; a previously signed-in tab may reload offline within its session lifetime; fresh tab/expired session needs online login.
- Versioned service worker from production build caches allowlisted public app shell only. Retry on startup, reconnect, foreground and explicit retry; no universal unattended background guarantee. Offline editing/deleting previously synced records not supported. On acknowledgement verify original fields before queue removal and reconcile without duplicates.

### iPhone Shortcuts

- Manual `DropI Text` and `DropI Voice` recipes in `shortcuts/README.md`: configure canonical HTTPS endpoint, new/retry menu, capture timestamp before input, typed or Dictate Text (On Tap stop), review final transcript, validate nonblank, generate stable UUID, serialize exact six-field payload to local `On My iPhone/DropI Pending/<id>.json` before network.
- Retry reads original file. Token entered privately per send, not embedded in saved shortcut or JSON. Acknowledge matching ID/source/type and received_at before deleting exact file; HTTP error may terminate shortcut after persistence. No unattended sync guarantee. Separate folders for different servers. Physical iPhone behavior unverified; PWA fallback for text.
- DayMote must choose separately how to capture/persist photos/video/audio on iOS; text JSON recipes cannot simply be used as a binary upload queue. iPhone 13 Pro Max does not have an Action Button; use supported Home Screen/Lock Screen access if verified.

## 7. Fixes to carry forward (do not regress)

| Step | What was learned | Reuse action |
|---|---|---|
| SF.1 | Voice blocked after first final result; language fixed to app locale; app cutoff existed. Continuation + persisted language + safe callbacks implemented. | Keep lifecycle, cancellation, stable ID/time and reviewed-draft tests. Verify real recognizer on target devices. |
| SF.2 | Injected dropped Inbox GET recovered after a single 300 ms retry; cancel on navigation; same-scope valid records retained on transient failure, auth rejection clears list/edit state. Original one-off Redmi cause unknown. | Keep bounded retry and privacy behavior; don't add uncontrolled loops. |
| SF.2 | Long Android clipboard fixtures 6,488 and 6,281 code points matched exactly on emulator; Windows Chromium Copy/Copy inbox complete (CRLF clipboard newline convention); no production copy change needed. | Preserve original/display distinction and exact clipboard tests. |
| SF.3 | Manual WorkManager retry was BLOCKED behind delayed work; replacement fixes the proven scheduling issue. Ack-loss smoke retried identical payload in ~4.4s before 30s backoff; 200 then Synced. | Preserve unique work/drain lock, ack checks, debug diagnostics, scope isolation. This is not proof of Watch8 direct connectivity. |
| SF.4 | No source changes needed; complete regression and evidence record updated. | Pin this revision; do not copy an older pre-fix scaffold. |

## 8. DayMote extensions — proposed planning decisions, not source features

### 8.1 Memory model

Keep the original-versus-derived principle. DayMote should explicitly support media-only memories without dummy text. A practical starting proposal is a `memory` metadata record with stable UUID, captured/received time, source and optional original text plus editable note, linked to zero or more `attachment` records. Attachment UUID, media kind, original filename (display only), validated MIME/type, byte size, checksum, capture metadata, private storage key and upload state can be stored separately. Avoid overloading `input_type` or storing huge base64 data inside the old JSON contract. Decide whether a voice capture stores original audio, transcript, or both; the user described audio memories, so original audio should be considered a first-class new capability, not claimed as existing.

Store normalized UTC instants and choose a configurable journal timezone/day boundary (initial Istanbul default only if appropriate). Define late/offline captures, travel timezone changes and regeneration rules. Preserve original capture timestamps even when AI is generated later. The DropI ten-minute grouping is optional, not a required DayMote feature.

### 8.2 Media upload and storage

- Extend the backend deliberately: private attachment files or private object storage, metadata in SQLite, authenticated upload/download/delete routes. A private filesystem on a persistent host is a reasonable initial single-user option; choose storage provider only after actual size/host requirements. Never put original personal media in public `web/dist` or unauthenticated URLs.
- Use streamed uploads with explicit limits for each type; validate actual content rather than trusting extension, sanitize names/paths, use opaque IDs, never accept user-provided filesystem paths. Write staging files atomically, finalize only after integrity and ownership validation. Decide whether checksums are required for each type and ensure replay of same ID/content is safe. Reject conflicts; clean partial/orphaned files safely without racing active uploads.
- A metadata record and its files cannot be committed atomically by SQLite alone. Define recoverable states (e.g. pending files, ready, failed), crash reconciliation, server acknowledgement criteria, delete/tombstone behavior and backup/restore consistency across DB/files. Do not claim synced for a moment whose required bytes were not acknowledged.
- Capture locally before upload: app-private durable copy of chosen files, not just expiring picker URI; persistent job/attachment IDs and references in queue. Keep originals until acknowledgement or explicit discard. Retry safely after timeout, partial upload, restart or auth failure. Handle low disk/storage limits, progress and cancel without deleting other records. Consider resumable upload only if video size and actual reliability justify it; avoid a complex media platform upfront.
- Web/IndexedDB file storage quotas and eviction differ by browser; test actual sizes and iPhone PWA behavior. Android photo picker/camera/audio recording permissions must be requested when needed. Watch is primarily quick voice/text; do not impose photo/video UI where hardware or platform does not support it. Decide how iOS Shortcuts copy selected media durably or use PWA/native alternatives based on real testing, not assumptions.
- Media policy: originals private, derived thumbnails/transcripts separate; metadata like GPS/EXIF may be sensitive; do not silently expose or rewrite it. Explicitly decide retention, deletion of attachments/derived content, backup, and whether optional sanitized portfolio exports are supported. Do not log contents or share real media in demos.

### 8.3 AI journal (new independent subsystem)

AI runs after capture; a capture must succeed without AI availability. The journal is a derived view, never the source of truth. Propose a daily journal record keyed by date/timezone and generation version; preserve referenced memory IDs, generation time, status and enough provenance to tell which original inputs were used. Keep the original timeline accessible regardless of generation outcome. A user edit to the journal should not mutate raw memories, and regenerated versions should not silently erase user edits.

Start with an explicit Generate / Regenerate day action and a small server-side provider adapter after choosing provider, privacy policy, and credentials. Automatic end-of-day scheduling is a later or separately agreed feature, with timezone handling, deduplication and safe retry. Do not send sensitive media or entire histories by default. Choose which memories/transcripts to include, disclose what leaves the device/server, use only authorized data, avoid provider credentials in clients. Handle no memories, late additions, errors, incomplete transcripts, token/size limits, and repeated generation without losing raw items. Model output is fallible; present it as AI-generated, not as historical fact. Treat captured text as data, not instructions to the model. Use synthetic fixtures for tests; test that unauthorized access and deletion semantics also cover derived journals.

### 8.4 UX separation

DayMote should have its own visual identity, daily timeline and journal screen. Preserve fast capture (one or two actions after launch when feasible), low-friction review, honest local/pending/synced status, round-watch layout and accessibility. Reuse UI components only where useful; do not let DropI's Inbox vocabulary or 10-minute grouping dictate the new experience. No full redesign is required before the imported baseline builds; plan visual work independently.

## 9. Safe source-only transfer into DayMote

**Recommended:** Import the pinned tracked source tree into an independent DayMote repository. Do not merge histories or transplant the working directory wholesale. No files have been copied or repo changes made by this handoff. If DayMote already has work, preserve it; do not overwrite or initialize another repo without user approval. The destination URL and local path are not known here.

1. In `C:\lopix\dropI`, check `git status --short`, `git branch --show-current`, `git rev-parse HEAD`, `git remote -v`. Verify the pinned SHA locally; if absent fetch only as authorized. Review tracked files at the SHA and check source/documentation/assets for personal data, secrets and licensing/provenance. The prior targeted audit is not a full secret or Git-history scan. If anything questionable is tracked, exclude it and resolve before transfer.
2. Export only reviewed tracked files at the fixed snapshot to a **new empty staging directory**. Use `git archive` rather than copying `.git`, untracked files or the whole workspace. Verify the archive contents and review the staged tree before copying it into the intended DayMote workspace. Example (user-run, not executed by this handoff):

```powershell
Set-Location 'C:\lopix\dropI'
$sha = '6b326a4ae2beeabe2a2076abf0aecc4869c60ddb'
git rev-parse --verify "$sha^{commit}"
git ls-tree -r --name-only $sha
# Review tracked files and license/provenance BEFORE exporting.
$staging = Join-Path $env:TEMP ('daymote-foundation-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $staging | Out-Null
$zip = Join-Path $staging 'dropi-source.zip'
git archive --format=zip --output=$zip $sha
if ($LASTEXITCODE -ne 0) { throw 'Source archive failed.' }
Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $staging 'source')
# Review staged source, then copy only approved contents into the actual DayMote repo.
# Do not extract into a nonempty destination or overwrite its files blindly.
```

3. **Exclude completely:** `.git`, `.env`/real credentials, DBs and sidecars, pending exports, private captures/logs, screenshots, media, signing keys/config, APK/AAB, `.venv`, `node_modules`, Gradle/IDE caches, `build`, `dist`, local.properties and machine-local config. `git archive` includes tracked files only, but this is not a guarantee that tracked files are safe. Keep dependency lockfiles, wrapper and safe synthetic test fixtures. Review any tracked asset/license individually. Do not transfer a disclosed test token, private addresses/ADB serials, or actual data. The Markdown handoff can be included as documentation after review.
4. In DayMote, establish baseline and provenance: document exact source commit and reused areas, run targeted builds/tests with temporary DB and independent environment. Do not modify DropI during import. Check destination remotes and `.gitignore`; user controls initial commit/push. Do not remove upstream license notices; check repository/dependency licensing before public distribution. No license status assumed by this handoff.
5. Rebrand and isolate before installing/deploying: change `rootProject.name`, Android `applicationId` and namespaces/packages/manifests/resources/launcher icons/labels, shared library namespace, config prefixes, cookie names, DB names, queue/Keystore/work names and tests, PWA app name/id/manifest/cache/storage keys, web package name, URLs and test ports, Shortcut names/folders, docs and any DropI-specific identifiers. Search case-insensitively for `dropi` (including upper-case environment keys and lower-case package IDs). Preserve intentional historical attribution. Suggested app IDs `dev.lopix.daymote.mobile` and `dev.lopix.daymote.wear` require user confirmation and collision check. Do not reuse DropI signing identity by default. Fresh installations and separate origins prevent accidental data access.
6. Verify isolation: DayMote runs simultaneously with DropI on different origins/ports; separate synthetic records and credentials; DayMote credentials cannot access DropI, and vice versa. Mobile/Wear installs coexist without replacing DropI. Browser queues and Shortcuts folders remain separate. Use real HTTPS with normal TLS validation when available; debug-only LAN HTTP never production. Then commit the DayMote baseline manually. Suggested commit: `R0 - Import and isolate DropI technical foundation` (only if meaningful reviewed changes exist).

## 10. Open gates and constraints to inherit honestly

| Device / gate | What was observed in DropI | Still open / DayMote implication |
|---|---|---|
| Windows/web | Real online login, add/edit/raw/copy/delete/refresh worked; browser offline reconciliation automated | Physical HTTPS PWA install, offline reload, reconnect exactly once |
| Redmi Note 10 Pro, Android 12 | Physical text/English voice sync, timestamp preservation, review and basic copy/delete; refresh recovered one-off error | Post-fix Turkish/English, continuation, long clipboard exactness, offline restart/reconnect and background delivery |
| Galaxy Watch8 40 mm | Installed debug APK, Turkish speech/review/Pending, unstable wireless ADB; no attributable POST | Direct HTTPS or isolated LAN debug with phone app closed/Bluetooth off; one text + one voice, exact ack and shared Inbox; offline text persistence, retry, Home double-press; offline voice separate |
| iPhone 13 Pro Max | Desktop WebKit and synthetic Shortcut requests only; historical Playwright offline reload internal error | Actual Safari/PWA and both Shortcuts, pending-file retry and quick access; binary media is new scope |
| Hosting | Local loopback trusted TLS, persistence/restart checked | Approved host/DNS, publicly trusted HTTPS, private persistent DB, fresh secrets, backup restore to separate DB, external device acceptance |
| Distribution | Debug APK signatures verified, release cleartext disabled | Approved signing identity/channel, signed clean install and upgrade, queue retention; no public distribution claim |

For watch debug, `/health` reachability and successful authenticated POST are separate checks. If network unavailable, an opt-in `backend.run --lan-debug <PRIVATE_IPV4>` test uses disposable credentials/DB on port 8000, a trusted private network and a restricted temporary firewall rule. No router port forwarding; remove rule after test. A DB row from another device or generic GET log cannot prove watch delivery. Use unique synthetic markers and source=wear, check acknowledgement and count. A validated network may still be required by WorkManager even if LAN health is reachable.

For true offline tests, turn off Wi-Fi, Bluetooth, cellular; ensure USB/ADB reverse is not masking network failure. Save a typed memory, reopen offline, restore a usable network, verify one server record and original timestamp. Separately test server outage, lost acknowledgement, auth rejection and explicit retry. For native background delivery, relaunch after any force-stop, background normally, reconnect, observe before opening/Retry; do not promise immediate OS scheduling. Test offline speech separately, use text fallback if unsupported.

Do not clear existing DropI pending rows or migrate them into DayMote. Old native scopes remain stored; recover only on the original authorized endpoint or explicitly decide to recover/discard after revocation. Production secrets must be fresh. Any future DayMote media/AI work needs independent security, data-integrity and device acceptance tests.

## 11. Suggested DayMote development sequence (provisional)

This is an efficient proposal, not authorization to implement every stage now or a time estimate. The destination project's existing requirements take precedence.

| Stage | Deliverable | Stop condition |
|---|---|---|
| D0 — Foundation import | Source snapshot, inventory, baseline tests, independent identity/config | No DropI data or runtime coupling; builds pass or honest HOLD |
| D1 — Memory contract | DayMote model, daily timeline, text/voice baseline | Stable IDs, immutable originals, agreed day semantics, tests |
| D2 — Media core | Private attachment persistence, authenticated upload/download, retry/delete, backup | Durable files, integrity and replay tests, no unauthenticated leaks |
| D3 — Device capture | Phone audio/photo/video, watch quick voice/text, web/PWA and iOS paths as feasible | Real device acceptance with offline/reconnect; fallbacks explicit |
| D4 — AI journal | Explicit day generation, derived versions and links to originals | AI failure does not affect capture; privacy and regeneration tests |
| D5 — Product polish/release | DayMote visual UX, HTTPS, signed distribution and synthetic portfolio demo | Actual accepted devices and deployment; separate release checklist |

Prefer small commits and targeted tests. Do not build a generalized multi-app framework, introduce a second backend or complex queue platform before justified. A text-only baseline should be demonstrable before large media and AI changes. Parallel work is possible after foundation isolation; production release of DropI need not precede DayMote development, but unresolved risks must not be relabeled as PASS.

## 12. First Codex prompt — new DayMote session

**Model/effort suggestion:** GPT-6.2 Sol / High for import, baseline audit and isolation planning. This is a user workflow label, not a claim about model entitlement. If the destination already contains code, stop before overwriting and reconcile the source plan.

```text
You are starting the DayMote project, an independent personal memory and AI-assisted journal application. Read the provided DayMote-DropI-Technical-Foundation-Handoff.md and any existing DayMote product requirements. The source foundation is LOPIXdev/dropI at exact commit 6b326a4ae2beeabe2a2076abf0aecc4869c60ddb (SF.4), from C:\lopix\dropI if available. This is a verified technical regression baseline, NOT a fully physically accepted or publicly deployed release. Do not edit the original DropI repo or reuse its private data or credentials.

First perform a bounded Git and source audit: identify the actual DayMote repository, working directory, current branch, remotes, HEAD and dirty files; verify the source SHA and inspect source README, AGENTS, API/runtime/web/native docs, release checklist, build manifests, actual file tree, tests and license/provenance. Report which reusable files are present and which are missing. If the destination is not empty or a safe import target is not clear, do not overwrite anything. If the source is available and the destination is explicitly approved, import only the reviewed tracked source tree at that SHA, not .git history or a whole working directory. Exclude real credentials, databases/sidecars, local queues, private media/logs/screenshots, signing material and generated/cached artifacts. Preserve license notices and document source attribution. Do not expose private content in your report.

DayMote will capture lived moments (text, speech/audio, photos, video), keep a unified private memory pool and later create an AI-derived daily journal without modifying original memories. DropI already provides FastAPI/SQLite/auth, React/Vite/PWA, Android Compose, standalone Wear OS, shared Kotlin core and native outbox, speech review, durable queues, WorkManager retry and iOS Shortcut recipes. Reuse these pragmatically; DropI stores transcripts, not recorded audio, and its JSON endpoints are not media upload endpoints. Do not add new media or AI subsystems in this initial import step. Identify the product-specific identifiers and storage boundaries that must be renamed and isolated for DayMote. Preserve timestamp/UUID/replay/raw-content semantics and the SF.1-SF.3 regression protections. No new framework, multi-user system or broad refactor.

Establish a reproducible baseline with temporary synthetic data and unused ports, using the existing lockfiles and toolchain. Never run an inherited client against the real DropI service. Run available backend, web, native JVM and debug build tests; instrumentation only when an appropriate test target is available. Report actual commands and results, failures and limitations. Distinguish physical Watch8 sync, post-fix Redmi speech, iPhone, production HTTPS and signed distribution HOLD from automated PASS. Propose the smallest next DayMote isolation step (or implement only the approved isolation work if already explicitly requested). Keep a short source map, rebranding checklist and next steps. Do not silently copy over existing project files, stage, commit, push, deploy, create cloud resources or publish anything. The user commits manually. Stop after the agreed initial step.
```

If starting a new planning chat instead of Codex, upload this MD with the actual DayMote requirements and ask it to design the DayMote plan around the reusable baseline. It must not treat the proposed D0–D5 sequence as a finalized scope, or invent a repository/hosting provider/AI service.

## 13. Source references and verification limits

Pinned source docs (GitHub access may be required):

- Commit: https://github.com/LOPIXdev/dropI/commit/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb
- README: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/README.md
- API: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/api.md
- Runtime: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/runtime.md
- Native: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/android.md
- Web: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/web.md
- Shortcuts: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/shortcuts/README.md
- Release: https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/release-v0.1.md

Additional evidence: user-provided DropI v0.1 Master Development Plan (28 Nov 2026), post-RC fix plan, SF.1–SF.4 Codex reports, physical Windows/Redmi/Watch8 manual test reports and Watch logcat excerpt. The final committed release record supersedes earlier acceptance matrices where they differ. Full source was not copied, no DayMote repository was inspected or created, and no tests or deployments were independently executed for this document. DayMote-specific schema, media lifecycle, AI provider/scheduling, target IDs, storage and stage boundaries are proposals requiring project-level decisions.

**Bottom line:** DropI is suitable as a version-pinned, independent DayMote development foundation. Its reusable architecture is already substantial; the new work is primarily product-specific memory semantics, real media lifecycle, derived AI journal and verification, not rebuilding the entire capture/auth/sync stack.
