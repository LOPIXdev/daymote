# DropI

Historical DropI reference from SF.4. See the [current Daymote runtime guide](../../runtime.md) for Daymote configuration and commands.

DropI is an ADHD-friendly thought capture tool. Save a thought from the device already in your hand, then find it in one private Inbox. The capture flow asks only for the thought. Edit the display text later and the original stays intact until you delete the drop.

**v0.1 technical release candidate.** Local builds and integration checks passed. Public HTTPS, physical-device acceptance, and distribution remain open. [Release status and acceptance checklist](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/release-v0.1.md)

## Platforms

| Surface | Implemented |
| --- | --- |
| Windows and other desktop browsers | React web app and installable PWA with text capture, an IndexedDB queue, and Inbox read, edit, copy and delete. |
| Android | Native Kotlin app with typed capture, speech review, a durable outbox and the shared Inbox. |
| Wear OS | Standalone native Kotlin app with typed and dictated capture, review and a durable outbox. The watch contacts the API directly. |
| iPhone | Safari and Home Screen PWA for capture and Inbox. Manually build DropI Text and DropI Voice in Apple Shortcuts for quick capture. [PWA setup](docs/web.md#iphone-safari-and-home-screen) · [Shortcuts setup](shortcuts/README.md) |

```mermaid
flowchart LR
    Web["Web and PWA on Windows and iPhone"] -->|Same HTTPS origin, session and CSRF| API[FastAPI capture API]
    Android[Android app] -->|HTTPS and bearer token| API
    Wear[Standalone Wear OS app] -->|HTTPS and bearer token| API
    Shortcuts[Apple Shortcuts] -->|HTTPS and bearer token| API
    API --> DB[(Private SQLite)]
```

Native clients share Kotlin capture models, the HTTP client and Android outbox code. All surfaces use the versioned API. [API contract](docs/api.md)

## Windows setup

Use Git, Python 3.12 and Node.js 22.12 or newer with npm. Run these PowerShell commands from the repository root. Use the virtual environment directly without activation.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
```

## Run locally

Start the backend in one PowerShell window from the repository root. These commands generate distinct credentials if the shell has none and use an ignored SQLite file. Save and restore the same local owner credential from your password manager across shell restarts to keep access to that browser’s pending drops. [Environment placeholders](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/.env.example) · [Credential and configuration rules](docs/api.md#provision-the-service)

```powershell
$python = '.\.venv\Scripts\python.exe'
if (!$env:DROPI_OWNER_SECRET) { $env:DROPI_OWNER_SECRET = & $python -c 'import secrets; print(secrets.token_urlsafe(32))' }
if (!$env:DROPI_DEVICE_TOKEN) { $env:DROPI_DEVICE_TOKEN = & $python -c 'import secrets; print(secrets.token_urlsafe(32))' }
$env:DROPI_DB_PATH = './data/dropi.sqlite3'
$env:DROPI_WEB_ORIGIN = 'http://127.0.0.1:5173'
$env:DROPI_SECURE_COOKIE = 'false'
Set-Clipboard -Value $env:DROPI_OWNER_SECRET
& $python -m backend.run
```

Start Vite in a second window from the same directory.

```powershell
npm.cmd --prefix web run dev
```

Open [DropI](http://127.0.0.1:5173/), paste the owner credential into the sign-in form, then clear the clipboard with `Set-Clipboard -Value ([string]::Empty)` in another PowerShell window. Both [direct health](http://127.0.0.1:8000/health) and [health through Vite](http://127.0.0.1:5173/health) return HTTP 200 with `{"status":"ok"}`. Vite forwards `/api/v1` to the backend. Both ports are local-only. The backend reads the process environment. See the [API contract and provisioning instructions](docs/api.md).

## Test the installable build

The development server uses live modules. For the production worker, stop the backend with Ctrl+C and run the following in **the same backend shell** to keep its credentials and database.

```powershell
$env:DROPI_WEB_ORIGIN = 'http://127.0.0.1:4173'
& $python -m backend.run
```

In the web shell run:

```powershell
npm.cmd --prefix web run build
npm.cmd --prefix web run preview
```

Open [the local PWA](http://127.0.0.1:4173/) and sign in on this origin. The preview proxies the existing API on port 8000. Use the same hostname and port throughout an offline test. To switch back to development, restore the backend web origin to port 5173. The [web verification guide](docs/web.md) includes the offline, mobile and HTTPS checks.

## Checks

Run these from the repository root. The build checks TypeScript and writes the web bundle to `web/dist/`.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run test:browser
```

The browser regression uses installed Chrome, loopback ports 5179 and 8019, fresh credentials and a temporary database. To use another Chromium installation, set `DROPI_TEST_BROWSER` to its executable path. See the [disposable PowerShell smoke test](docs/api.md#local-smoke-test) for a manual API check on a separate port and database.

## Android and Wear OS debug installation

Install JDK 17, Android SDK Platform 35, Build Tools 35.0.0 and Platform-Tools. Run from the repository root. Set the SDK directory to the one shown by Android Studio if it differs from the default below.

```powershell
$env:JAVA_HOME = Read-Host 'JDK 17 directory'
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
Set-Location android
.\gradlew.bat :core:test :native:testDebugUnitTest :mobile:testDebugUnitTest :wear:testDebugUnitTest :mobile:assembleDebug :wear:assembleDebug
```

Enable USB debugging on the phone and use wireless debugging on the watch. Pair and connect the watch using the steps in the native guide, then use the serials shown by ADB. [Native setup and wireless pairing](docs/android.md#install-and-launch-with-adb)

```powershell
$adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
& $adb devices -l
$phone = Read-Host 'Phone serial'
$watch = Read-Host 'Watch serial'
& $adb -s $phone install -r 'mobile\build\outputs\apk\debug\mobile-debug.apk'
& $adb -s $phone shell am start -n dev.lopix.dropi.mobile/.MainActivity
& $adb -s $watch install -r 'wear\build\outputs\apk\debug\wear-debug.apk'
& $adb -s $watch shell am start -n dev.lopix.dropi.wear/.MainActivity
```

In **Connection** on each device, set the HTTPS API base ending in `/api/v1` and enter the device bearer token privately. Debug APKs are for testing. Use disposable data and credentials for [opt-in native LAN debugging](docs/runtime.md#lan-debug).

## Deployment and limitations

Serve `web/dist/` and forward `/health` and `/api/v1` on one HTTPS origin. Run one supervised FastAPI process with a private, persistent SQLite directory. Set the exact `DROPI_WEB_ORIGIN`, use secure cookies, and provision the owner credential and device token separately. [Runtime configuration and backup](docs/runtime.md#deployment-checklist)

- **Pending** means saved on the current device. **Synced** requires server acknowledgement. The PWA retries while open or on return. Android and Wear OS background delivery is scheduled by the OS. Shortcuts use an explicit pending-file retry when supported on the device.
- Dictation depends on the installed speech service, language and connectivity. Offline recognition needs a device check. Use typed capture when recognition is unavailable. [Cross-device evidence](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/s4.2-verification.md)
- The [release record](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/release-v0.1.md) covers public TLS, physical-device checks, signed distribution, and a screenshot/video preview made with disposable data.

## Reuse in a separate app

For a future independent voice journal, copy the capture API, authentication, SQLite persistence, Kotlin core and outbox, speech adapter, and web foundation as needed. Give the journal its own database, credentials and product rules. Journal generation belongs to that app.
