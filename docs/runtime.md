# Daymote runtime and product isolation

SP1.2 gives the imported capture foundation its own configuration and storage. Web, phone, and standalone Wear OS still use `/api/v1` and its inherited capture contract. Use a dedicated Daymote origin and credentials. The [DropI reference tree](reference/dropi/README.md) documents the predecessor for provenance.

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

Supply the [environment template](../.env.example) values through the Daymote process environment. Provision fresh, distinct `DAYMOTE_OWNER_SECRET` and `DAYMOTE_DEVICE_TOKEN` values privately. The documented local setup uses Python 3.12, Node 22.12 or newer, and the pinned dependency files. The Android build declares JDK 17 toolchains, Gradle 8.13, SDK 35, and separate phone and Wear app modules.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
```

- `DAYMOTE_DB_PATH` defaults to `./data/daymote.sqlite3` relative to the API process. Use dedicated private storage for each Daymote environment. For isolated checks use a fresh temporary absolute path.
- `DAYMOTE_SECURE_COOKIE` defaults to `true` and requires an explicit HTTPS `DAYMOTE_WEB_ORIGIN`. For disposable loopback HTTP, set it to `false` and use the exact web address from the table. The development origin is the default in that mode. Set the exact preview origin for preview use.
- From the repository root, start the configured API with `.\.venv\Scripts\python.exe -m backend.run`. Start Vite with `npm.cmd --prefix web run dev`. For the production build use `npm.cmd --prefix web run build`, followed by `npm.cmd --prefix web run preview`.
- Automated backend checks use `.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v`. `npm.cmd --prefix web test` runs web unit tests. After building, `npm.cmd --prefix web run test:browser` starts its own loopback API and uses generated credentials, temporary SQLite, and a disposable Chromium profile.
- The explicit `backend.run --lan-debug <private-IPv4>` mode listens on port `18470`, requires a fresh `DAYMOTE_LAN_DEVICE_TOKEN`, and uses disposable SQLite. Only debug Android manifests allow cleartext. Release Android provisioning requires HTTPS. Normal API startup binds to loopback.

For an authorized hosted installation, terminate TLS on the dedicated Daymote origin and serve only `web/dist`. Proxy `/health` and `/api/v1` to the supervised loopback API. Keep process credentials, database storage, and backups outside the web root. `python -m backend.backup <source> <new-destination>` writes a new SQLite copy and checks its integrity. Hosted restore, public TLS, and release signing remain in the [deferred QA register](DEFERRED_QA_REGISTER.md).

## Android builds

Point `JAVA_HOME` at a JDK 17 installation and `ANDROID_HOME` at the SDK with platform 35. From `android/`, use `./gradlew.bat :mobile:assembleDebug :wear:assembleDebug` on Windows. The modules produce independent debug packages under their respective `build/outputs/apk/debug/` directories. Both clients start without a configured API destination. Connection provisioning uses the authorized Daymote HTTPS API URL ending in `/api/v1` and its device token.

## Identity and storage boundaries

| Surface | Daymote identifiers |
| --- | --- |
| Backend | `DAYMOTE_*`, `data/daymote.sqlite3`, `daymote_session`, `daymote-csrf-v1` |
| Web | `daymote-web`, PWA ID `/daymote`, `daymote-shell-*`, `daymote.pending`, `daymote.session`, `daymote.activeSession`, `Daymote local queue v1` fingerprint domain |
| Android | `dev.lopix.daymote.mobile`, `dev.lopix.daymote.wear`, `dev.lopix.daymote.core`, `dev.lopix.daymote.nativecapture` |
| Native state | `daymote-outbox`, `daymote_outbox.db`, `daymote_connection`, per-app `daymote.*.connection` Keystore aliases, `daymote_capture` preferences, `daymote_thought` Wear input key, `DaymoteSync` debug tag |

The repository search found no competing application ID declarations. Phone and Wear keep separate app data and use fresh enrollment. Browser state is scoped to the Daymote origin and credentials. The temporary PWA icons and inline mark are Daymote placeholders. The isolation introduces no migration or automatic adoption of predecessor state.
