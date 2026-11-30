# DropI runtime

Run one supervised Python 3.12 process with a writable, persistent SQLite directory. The [Windows setup and run commands](../README.md#windows-setup) use the pinned Python requirements. Start the service from the checkout with its virtual environment.

```powershell
.\.venv\Scripts\python.exe -m backend.run
```

The launcher starts one worker at `127.0.0.1:8000`, disables access logs, and allows up to 15 seconds for graceful request shutdown. Stop with Ctrl+C locally or a graceful stop from the host supervisor. Wait for the process to exit, then start it with the same environment and database path. Give the supervisor more than 15 seconds before forced termination. Keep the database and its containing directory on persistent local storage across releases. The service initializes and checks the schema at startup.

## API URLs

| Environment | Origin | API base |
| --- | --- | --- |
| Direct local | `http://127.0.0.1:8000` | `http://127.0.0.1:8000/api/v1` |
| Vite development | `http://127.0.0.1:5173` | `http://127.0.0.1:5173/api/v1` |
| Local PWA preview | `http://127.0.0.1:4173` | `http://127.0.0.1:4173/api/v1` |
| Opt-in LAN debug | `http://<host-private-ip>:8000` | `http://<host-private-ip>:8000/api/v1` |
| Hosted | Confirmed HTTPS origin after deployment | Confirmed HTTPS origin followed by `/api/v1` |

Health is always `GET /health` on the origin, outside the API prefix. Expect HTTP 200 and `{"status":"ok"}`. For local PowerShell, run `Invoke-RestMethod http://127.0.0.1:8000/health`.

## LAN debug

**Debug HTTP is unencrypted.** Use only disposable captures and a fresh debug token on a trusted private network. The launcher binds only the requested RFC 1918 address, gives the API a temporary SQLite file, and generates a separate owner credential. Use bearer authentication for device checks. On Windows, use `ipconfig` to find the IPv4 address of your active LAN adapter.

```powershell
$python = '.\.venv\Scripts\python.exe'
$env:DROPI_LAN_DEVICE_TOKEN = & $python -c 'import secrets; print(secrets.token_urlsafe(32))'
$lanIp = Read-Host 'Private IPv4 address assigned to this PC'
try {
    & $python -m backend.run --lan-debug $lanIp
} finally {
    Remove-Item Env:DROPI_LAN_DEVICE_TOKEN -ErrorAction SilentlyContinue
}
```

From a device on the same LAN, open `http://<host-private-ip>:8000/health`. For authenticated testing, configure the same disposable token privately in the trusted test client. If a firewall rule is needed, limit TCP 8000 to the private profile and the test device or local subnet. Remove the temporary rule after testing and avoid router port forwarding. Stop with Ctrl+C. The launcher removes the temporary database on normal shutdown.

## Deployment checklist

Use one host with Caddy serving TLS and the built web app, and a supervised FastAPI process listening on loopback. A canonical public host has yet to be confirmed. The example hostname is a placeholder.

1. On the chosen host, build the same checkout using Python 3.12 and Node.js 22.12 or newer. Run from the repository root on a POSIX host. Use the [Windows equivalents](../README.md#windows-setup) for local builds on Windows.

   ```sh
   python3.12 -m venv .venv
   .venv/bin/python -m pip install -r backend/requirements.txt
   npm --prefix web ci
   npm --prefix web run build
   ```

2. Set the API service working directory to the checkout and its command to `.venv/bin/python -m backend.run`. Set `DROPI_DB_PATH` to an absolute path in private persistent storage outside the checkout and web root. Give the service account write access to that directory. Provision distinct `DROPI_OWNER_SECRET` and `DROPI_DEVICE_TOKEN` through the supervisor’s private environment. Set `DROPI_SECURE_COOKIE=true` and `DROPI_WEB_ORIGIN=https://dropi.example.invalid`, replacing the example with the exact origin. Use one worker, allow more than 15 seconds for graceful shutdown and supervise restarts. [API environment contract](api.md#provision-the-service)
3. Supply `DROPI_HOST` to Caddy as the approved public hostname, without a scheme or path. Set `DROPI_WEB_ROOT` to the absolute `web/dist` path. Keep Caddy’s certificate storage persistent, point DNS at the host, and make ports 80 and 443 reachable for automatic HTTPS. Keep port 8000 private. Configure Caddy with the following `Caddyfile` and run `caddy validate --config Caddyfile --adapter caddyfile` with the same proxy environment before loading it in the supervised process. [Caddy HTTPS setup](https://caddyserver.com/docs/quick-starts/https)

   ```caddyfile
   {$DROPI_HOST} {
	@backend path /health /api/v1 /api/v1/*
	handle @backend {
		reverse_proxy 127.0.0.1:8000
	}

	handle {
		root "{$DROPI_WEB_ROOT}"
		@shell path / /index.html /sw.js /manifest.webmanifest
		header @shell Cache-Control "no-cache"
		header /manifest.webmanifest Content-Type "application/manifest+json"
		file_server
	}
   }
   ```

4. Serve only the build directory. The app uses `/` for navigation, and missing static assets return 404. The proxy forwards API paths and headers to loopback, and preserves the API’s `Cache-Control: no-store`. Keep request-body and credential logging disabled. After deploying on the approved host, run the [final acceptance checklist](https://github.com/LOPIXdev/dropI/blob/6b326a4ae2beeabe2a2076abf0aecc4869c60ddb/docs/release-v0.1.md#final-acceptance-checklist).

## Backup and restore

Keep backups as private as the live database. Use a private backup directory and a fresh destination filename. The utility uses SQLite's backup API and checks the resulting file, so a backup can run while the application is active. It refuses to overwrite any existing destination.

```powershell
$python = '.\.venv\Scripts\python.exe'
$backup = Join-Path (Split-Path $env:DROPI_DB_PATH -Parent) ("dropi-backup-" + [guid]::NewGuid() + ".sqlite3")
& $python -m backend.backup $env:DROPI_DB_PATH $backup
if ($LASTEXITCODE -ne 0) { throw 'Backup failed.' }
```

To restore, stop the service and keep the prior database intact. Copy the chosen backup into a new file in the private persistent directory. Update the supervisor's database path only after the copy succeeds. Rotate the owner secret before serving the restored snapshot so old browser sessions cannot become valid again.

```powershell
$restored = Join-Path (Split-Path $env:DROPI_DB_PATH -Parent) ("dropi-restored-" + [guid]::NewGuid() + ".sqlite3")
& $python -m backend.backup $backup $restored
if ($LASTEXITCODE -ne 0) { throw 'Restore failed.' }
$env:DROPI_DB_PATH = $restored
$env:DROPI_OWNER_SECRET = & $python -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Start the service, check health and confirm an expected capture through authenticated read. A restore returns the inbox and tombstones to the snapshot time. Pause client sync until any later deletions are reconciled.
