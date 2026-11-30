# SP1.1 source import

Daymote imported reviewed source from [LOPIXdev/dropI SF.4](https://github.com/LOPIXdev/dropI/commit/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb). The source commit is `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` and its tree is `c68541c8c8a0e52ac0a520aad24853a0e2ec1cd7`. The local source was `C:\lopix\dropI`, on `main` with the configured `LOPIXdev/dropI` origin. The destination was `C:\lopix\daymote`, on `main` at `212c169f856244eb7eae348c9b86c816d5f94e96` with the configured `LOPIXdev/daymote` origin. Daymote started with a tracked README and seven untracked planning and handoff files, all preserved.

The input was a local `git archive` of the exact commit, extracted to a fresh temporary directory. The byte-exact export used `git -c core.autocrlf=false archive` to disable checkout line-ending conversion for that invocation. The archive had 90 regular files. Its path set and Git blob hashes matched the pinned tree. The source working tree supplied no imported bytes, and its untracked audit remained outside the export. The two reports already under `plan/dropI-tech-reports/` were reviewed as references.

## Included source

| Source paths | Files | Contents |
| --- | ---: | --- |
| `backend/` | 7 | FastAPI server, authentication, SQLite storage, launcher, backup utility, pinned requirements and tests. |
| `web/` | 27 | React app, API and queue code, package manifest and lockfile, build scripts, PWA shell assets, unit and browser tests. |
| `android/` | 40 | `core`, `native`, `mobile` and `wear` modules, Gradle catalog and wrapper, manifests, JVM and instrumentation tests, synthetic fixtures and fakes. |
| `.env.example`, `.gitignore` | 2 | Blank example credential fields and inherited artifact exclusions. |
| `README.md`, `docs/{android,api,runtime,web}.md`, `shortcuts/README.md` | 6 | Historical technical references under [`docs/reference/dropi/`](reference/dropi/README.md), preserving the source directory layout inside that directory. |

Of the 82 imported files, 80 match the pinned blobs byte for byte. The relocated DropI README links to the imported environment template and the pinned release and S4.2 records. The relocated runtime guide links to the pinned release checklist. Those link updates are the only changes to copied bytes. The root Daymote README takes precedence as the repository entry point.

The three PNGs under `web/public/` remain temporarily because `web/scripts/build-worker.mjs` reads all three during a production build. The HTML and web manifest reference them, and `web/src/Icon.tsx` includes the inline DropI mark used by the app. Replace this branding in SP1.2 while keeping the shell asset dependencies consistent.

## Exclusions and attribution

- Eight tracked source files stayed upstream: `AGENTS.md`, `docs/design.md`, `docs/foundation.md`, `docs/handoffs/F3-HANDOFF.md`, `docs/release-v0.1.md`, `docs/s4.2-verification.md` and both DropI plans under `plan/`. The pinned [source instructions](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/AGENTS.md) and [SF.4 release record](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/release-v0.1.md) remain provenance references.
- The transfer excluded source Git history and metadata, the untracked audit, real environment files, credentials and signing files, databases and sidecars, pending data, backups, private media and logs, machine configuration, dependency directories, caches, build outputs, and APK/AAB packages. Filename and content checks covered the included files. The wrapper JAR and three build-required PNGs are the only imported binaries.
- The pinned tree has no project-level license or notice file. The import attributes the source to `LOPIXdev/dropI` and preserves the Gradle wrapper scripts' Apache-2.0 copyright and SPDX notices, the wrapper JAR's embedded license, and dependency metadata. The project source and temporary artwork redistribution terms and any broader third-party attribution obligations remain unverified for release.

## Verification and next step

Static checks verified 32 build inputs, including both web manifests, the worker inputs, four Gradle module declarations and five Android manifests. The npm lockfile dependency declarations matched the package manifest. All six Python files parsed without importing application code. The review covered synthetic credentials, loopback and example addresses, package URL destinations, common credential signatures, artifact paths and the four imported binaries. This was a targeted source review.

SP1.2 owns isolation of the inherited runtime names and defaults, including backend environment variables, SQLite paths, ports and cookie scope, browser storage and service-worker caches, Android app IDs and native storage, and PWA branding. Keep the imported setup instructions as historical references. Application tests, builds, browser checks and safe emulator verification follow isolation in SP1.3. The [deferred QA register](DEFERRED_QA_REGISTER.md) records the open finalization checks. DropI's reported SF.4 results are predecessor evidence.
