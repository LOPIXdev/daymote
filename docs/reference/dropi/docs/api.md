# DropI capture API

## Provision the service

Supply settings through the server process environment. `.env.example` lists the keys. The application reads process variables.

| Key | Setting |
| --- | --- |
| `DROPI_OWNER_SECRET` | Required web login credential. Generate 32 random bytes with Python's `secrets.token_urlsafe(32)`. |
| `DROPI_DEVICE_TOKEN` | Required bearer token. Make a separate call to `secrets.token_urlsafe(32)`. |
| `DROPI_DB_PATH` | Persistent SQLite file. Defaults to `./data/dropi.sqlite3` relative to the server's working directory. The service creates the parent directory and initializes schema version 1 on startup. |
| `DROPI_SECURE_COOKIE` | Defaults to `true`. Set `false` for local loopback HTTP only. |
| `DROPI_WEB_ORIGIN` | Exact browser origin, including any non-default port. Supply an HTTPS origin in secure mode. Local mode defaults to `http://127.0.0.1:5173`. Use no path or trailing slash. |

The two distinct credentials must each be 43–128 URL-safe characters (`A–Z`, `a–z`, `0–9`, `_`, `-`). Use the generator for full entropy. Startup fails if either credential is missing or invalid. For HTTPS, use a private server-side secret store or process environment and keep the SQLite file outside served directories. Provision the bearer token only to trusted clients through their private configuration. Send credentials in the HTTPS request body or authorization header. Keep them out of URLs, access logs, and public web assets. Rotating the owner secret invalidates existing sessions. Rotating the device token takes effect when the server restarts.

## Health and authentication

`/api/v1` is the API prefix. See the [runtime guide](runtime.md#api-urls) for the API base URLs by environment.

`GET /health` is public. It returns HTTP 200 with `{"status":"ok"}` after successful startup.

Native clients and Shortcuts send `Authorization: Bearer <provisioned-device-token>` on every capture request. If an authorization header is present, the capture route uses bearer authentication.

The web client uses relative URLs and same-origin requests. The API sends no CORS permissions. To sign in, send

```http
POST /api/v1/auth/login
Origin: http://127.0.0.1:5173
Content-Type: application/json

{"credential":"<provisioned-owner-secret>"}
```

The response is HTTP 200 with `{"csrf_token":"<session-csrf-token>"}` and the host-only `dropi_session` cookie. The cookie is HttpOnly, SameSite=Strict, scoped to `/api/v1`, and Secure in HTTPS mode. The session expires after 12 hours. Keep the returned CSRF token in the web tab's session storage if it needs to survive reload. Sign in again if the token is unavailable.

On cookie-authenticated `POST`, `PATCH`, and `DELETE` capture requests, send `X-CSRF-Token: <session-csrf-token>`. The browser supplies the configured `Origin` header and the session cookie. Cookie-authenticated reads need the cookie. To sign out, call `POST /api/v1/auth/logout` with the session cookie, configured origin, and CSRF header. Send an empty body. HTTP 204 clears the cookie and revokes the session on the server.

## Captures

Send `Content-Type: application/json` for JSON requests. Use a client-generated UUID in `id`. Keep that ID and the original create fields together when queuing or retrying. Both text fields accept 1–10,000 Unicode characters and require a non-whitespace character. Leading and trailing whitespace, newlines, and Unicode are stored unchanged. The HTTP request body limit is 262,144 bytes.

```http
POST /api/v1/captures
Content-Type: application/json
Authorization: Bearer <provisioned-device-token>

{
  "id": "b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d",
  "raw_text": "  Try a shorter capture flow.\n",
  "captured_at": "2026-11-28T15:20:00+03:00",
  "source": "android",
  "input_type": "text"
}
```

An initial create returns HTTP 201. Response example

```json
{
  "id": "b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d",
  "raw_text": "  Try a shorter capture flow.\n",
  "text": "  Try a shorter capture flow.\n",
  "captured_at": "2026-11-28T12:20:00.000000Z",
  "received_at": "2026-11-28T12:20:03.004200Z",
  "source": "android",
  "input_type": "text"
}
```

- `source` accepts `web`, `android`, `wear`, `ios_shortcut`, or `windows`. `input_type` accepts `text` or `voice`.
- `captured_at` requires an ISO 8601 date and time with seconds, an optional 1–6 digit fraction, and an explicit `Z` or numeric offset such as `+03:00`. Both timestamps are stored and returned in UTC with six fractional digits. The server sets `received_at` on the first successful insert.
- Omit `text` to use `raw_text` as the initial display text. An explicit `text` must be valid text. `null` and unknown fields return HTTP 422.
- Repeating the original payload with the same ID returns HTTP 200 and the current record, including any edit and the original `received_at`. Equivalent timestamp offsets, UUID spellings that resolve to the same UUID, and an explicit `text` equal to the omitted default count as the same values. Text equality includes whitespace. A different original payload for the same live ID returns HTTP 409 with `{"detail":"capture_id_conflict"}`.
- `GET /api/v1/captures` returns HTTP 200 and a JSON array of records in newest `captured_at` order. Equal timestamps sort by canonical UUID ascending. An empty inbox returns `[]`.
- `PATCH /api/v1/captures/b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d` takes `{"text":"Shorter capture flow"}` and returns HTTP 200 with the updated record. Only `text` is writable. An unknown or deleted ID returns HTTP 404 with `{"detail":"capture_not_found"}`.
- `DELETE /api/v1/captures/b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d` takes an empty body and returns HTTP 204. The delete transaction removes the record and persists only the UUID in the tombstone table. Repeated deletes and deletes before the first create reserve the UUID and return HTTP 204. Every later valid create for that UUID returns HTTP 409 with `{"detail":"capture_deleted"}`. Treat either 409 as terminal for that queued request.

### Error responses

| HTTP | Response and meaning |
| --- | --- |
| 400 | `{"detail":"unexpected_request_body"}` if logout or delete includes a body within the size limit. A body the HTTP parser cannot read can also return 400. |
| 401 | `{"detail":"unauthorized"}` for missing or invalid authentication, expired sessions, or incorrect login credentials. |
| 403 | `{"detail":"origin_not_allowed"}` or `{"detail":"invalid_csrf_token"}` for a failed browser check. |
| 404 | `{"detail":"capture_not_found"}` on PATCH for an absent capture. |
| 409 | `{"detail":"capture_id_conflict"}` or `{"detail":"capture_deleted"}`. |
| 413 | `Content Too Large` when the HTTP body exceeds the byte limit. |
| 415 | `{"detail":"unsupported_media_type"}` for login JSON sent under another JSON media type. Send `application/json`. |
| 422 | `{"detail":"invalid_request"}` for malformed JSON, invalid fields, invalid UUIDs, or a missing JSON body. |

## Local smoke test

Run from the repository root after setup. This starts a separate loopback server on port 8001, uses fresh credentials and a temporary database, then stops the server and removes the database. Use a free port 8001.

```powershell
$repo = (Get-Location).Path
$smokeDb = Join-Path ([IO.Path]::GetTempPath()) ("dropi-" + [guid]::NewGuid() + ".sqlite3")
$deviceToken = & '.\.venv\Scripts\python.exe' -c 'import secrets; print(secrets.token_urlsafe(32))'
if (-not $deviceToken) { throw 'Could not generate a device token.' }
$portCheck = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 8001)
try { $portCheck.Start() } finally { $portCheck.Stop() }
$smoke = Start-Job -ArgumentList $repo, $smokeDb, $deviceToken -ScriptBlock {
    param($repoPath, $dbPath, $token)
    Set-Location -LiteralPath $repoPath
    $python = '.\.venv\Scripts\python.exe'
    $env:DROPI_OWNER_SECRET = & $python -c 'import secrets; print(secrets.token_urlsafe(32))'
    $env:DROPI_DEVICE_TOKEN = $token
    $env:DROPI_DB_PATH = $dbPath
    $env:DROPI_WEB_ORIGIN = 'http://127.0.0.1:8001'
    $env:DROPI_SECURE_COOKIE = 'false'
    & $python -m uvicorn backend.main:app --host 127.0.0.1 --port 8001 --no-access-log
}
try {
    $base = 'http://127.0.0.1:8001'
    $health = $null
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try {
            $health = Invoke-RestMethod "$base/health" -TimeoutSec 2 -ErrorAction Stop
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if ($health.status -ne 'ok') { throw 'Smoke server failed to start.' }

    $url = "$base/api/v1/captures"
    $headers = @{ Authorization = "Bearer $deviceToken" }
    $sample = @{
        id = [guid]::NewGuid().ToString()
        raw_text = "  Temporary DropI smoke capture. "
        captured_at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.ffffffZ')
        source = 'windows'
        input_type = 'text'
    }
    $json = $sample | ConvertTo-Json -Compress
    $created = Invoke-RestMethod $url -Method Post -Headers $headers -ContentType 'application/json' -Body $json
    $itemUrl = "$url/$($sample.id)"
    $null = Invoke-RestMethod $itemUrl -Method Patch -Headers $headers -ContentType 'application/json' -Body '{"text":"Edited smoke capture"}'
    $retry = Invoke-RestMethod $url -Method Post -Headers $headers -ContentType 'application/json' -Body $json
    $listed = Invoke-RestMethod $url -Headers $headers
    if (@($listed).Count -ne 1 -or $listed[0].id -ne $sample.id -or
        $retry.raw_text -cne $sample.raw_text -or $retry.text -cne 'Edited smoke capture' -or
        $retry.received_at -ne $created.received_at) {
        throw 'Capture retry or list check failed.'
    }
    $null = Invoke-RestMethod $itemUrl -Method Delete -Headers $headers
    'PASS: Created, edited, retried, listed, and deleted one temporary capture.'
} finally {
    Remove-Job $smoke -Force
    foreach ($path in @($smokeDb, "$smokeDb-journal", "$smokeDb-wal", "$smokeDb-shm")) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
    Remove-Variable deviceToken, headers -ErrorAction SilentlyContinue
}
```
