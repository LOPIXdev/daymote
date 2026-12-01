# Authentication and access

Daymote has one private owner. A new database receives one random, persistent owner ID. The server derives the authenticated owner from the session or device row and uses that owner in every capture query, including replay and tombstone lookup. The same database keeps its ID across restarts, owner-secret rotation and device re-enrollment. A fresh database has a different ID, even if it uses the same address or owner secret.

## Browser sessions

- Configure `DAYMOTE_OWNER_SECRET` as 32 or more cryptographically random bytes encoded as URL-safe text. The server accepts 43–128 URL-safe characters and compares credentials in constant time. Host on an authorized HTTPS origin with the API bound to loopback behind the TLS proxy.
- `POST /api/v1/auth/login` accepts JSON with `credential` and requires the exact configured `Origin`. Success sets an opaque, random `daymote_session` cookie and returns `csrf_token` and `owner_id`. The cookie is host-only, `HttpOnly`, `SameSite=Strict`, scoped to `/api/v1`, and `Secure` for HTTPS. The cookie and server session expire after 12 hours without sliding renewal. SQLite stores a keyed session digest and the owner association.
- Protected browser requests send `X-CSRF-Token`, including reads so a stale tab cannot use a newer sign-in's cookie. Mutations also require the exact configured `Origin`. There is no cross-origin credentialed API. A valid login replaces the session identified by the presented cookie. `POST /api/v1/auth/logout` requires the session, origin and CSRF, deletes the server row and clears the cookie.
- To rotate the owner credential, stop the supervised API, replace its environment secret and restart against the same database. Startup invalidates previous browser sessions, even if that secret is restored in a later restart. Re-enroll a compromised device separately. Operational logs should omit bodies, cookies, authorization headers and CSRF values. The standard API runner disables access logging and validation failures use a generic response.

## Device administration

Run these commands locally from the repository root with the virtual environment's Python and the explicit private Daymote database path. OS access to this file is the administration boundary. There is no network provisioning or revocation endpoint.

```powershell
.\.venv\Scripts\python.exe -m backend.admin --db .\data\daymote.sqlite3 issue-device phone --days 90
.\.venv\Scripts\python.exe -m backend.admin --db .\data\daymote.sqlite3 issue-device capture --days 90
.\.venv\Scripts\python.exe -m backend.admin --db .\data\daymote.sqlite3 list-devices
.\.venv\Scripts\python.exe -m backend.admin --db .\data\daymote.sqlite3 revoke-device <device-id>
```

Issue a separate credential for each phone, watch or Shortcut. The issuance command prints JSON once to private stdout with the public device ID, role, UTC Unix expiry and bearer token. Use a private terminal or private credential transfer and keep this output out of transcripts, logs and source control. Expiry defaults to 90 days and can be set to 1–365 days. Listing prints IDs, roles, expiries and revocations. Revocation takes the public device ID and blocks later authorizations for that credential. It is idempotent for a known ID. A request already authorized may finish.

Each token contains a version, the public owner and device IDs, a role and 256 random secret bits. The server stores only its domain-separated SHA-256 digest and verifies the whole token with a constant-time comparison after looking up the device and owner. Altering any token component breaks authentication. Send the token as `Authorization: Bearer <token>` over HTTPS. An invalid, expired, revoked or foreign token returns `401 unauthorized`. Valid credentials without the route permission return `403 insufficient_scope`. Supplying an Authorization header selects device authentication on the capture routes, including when a cookie is present. Private API responses use `Cache-Control: no-store`.

Re-enrollment issues a replacement device credential. Revoke the old device ID to retire it. Android phone accepts `phone` enrollment and Wear accepts `capture` enrollment. Both keep the credential encrypted at rest with Android Keystore, bind the outbox to the canonical API URL and owner ID, and verify enrollment before transmitting pending text. SP2.4 keeps this scope unchanged while the queued payload moves to the canonical Memory API shape. A previously blocked queue can retry with the replacement credential for the same owner and URL. The web queue uses browser origin and the authenticated owner ID. Changing owner or URL selects a different queue.

## Current routes and future permission boundary

| Route or operation | Owner session | Phone | Capture-only |
| --- | --- | --- | --- |
| `GET /health` | Public liveness | Public liveness | Public liveness |
| `POST /api/v1/auth/login` | Owner secret and exact origin | Denied | Denied |
| `POST /api/v1/auth/logout` | Session, origin and CSRF | Denied | Denied |
| `GET /api/v1/auth/device` | Device bearer required | Own owner ID and role | Own owner ID and role |
| `POST /api/v1/memories` | Create or replay with record | Create or replay with record | Create or replay with receipt |
| `GET /api/v1/memories` and `GET /api/v1/memories/{id}` | Read journal days and records | Read journal days and records | Denied |
| `GET /api/v1/memories/{id}/revisions/{revision_id}` | Read | Read | Denied |
| `POST /api/v1/memories/{id}/revisions` | Manual revision | Manual revision | Denied |
| `DELETE /api/v1/memories/{id}` | Delete | Denied | Denied |
| `PUT /api/v1/memories/{id}/assets/{asset_id}/content` | Any pending memory | Memories it declared | Memories it declared |
| `GET /api/v1/memories/{id}/status`, `POST .../finalize` | Any | Any | Memories it declared |
| `GET`/`HEAD /api/v1/memories/{id}/assets/{asset_id}/content` | Read media | Read media | Denied |
| `/api/v1/captures` (any method) | Retired, `404` | Retired, `404` | Retired, `404` |

Capture-only create returns exactly `id`, `captured_at` and `received_at`, including after an authorized edit. Changed payloads and tombstones return the same generic `memory_id_conflict` for capture-only callers. Browser and phone receive the full authorized create/replay representation. The [Memory API](api.md) lists the complete error taxonomy.

Memory and revision handlers authorize the operation and resolve the resource under the authenticated owner. Phone's read/edit scopes cover owner's metadata and manual text revisions. Capture-only grants creation and the matching receipt. SP3.2 adds the dedicated `read_media` grant for original bytes and ranges. The owner session and phone credentials hold it; capture-only credentials do not. Destructive media operations remain owner-only through memory deletion.

Pending uploads belong to the principal that declared the memory, recorded in `media_uploaders` (schema version 7) as a device ID or as the owner session. A device may upload, check status and finalize only its own pending memories, while the owner session may act on any. Unbound capture-only requests receive the same `404` as a missing memory. Revoking a device stops its uploads with `401`. A re-enrolled device takes over by replaying the exact original declaration, which requires every declared digest; a different payload conflicts. Only bytes matching the declared SHA-256 can ever become ready, whoever uploads them. File or object IDs, revision IDs and filenames never confer authority. Authorize every metadata, revision, staged upload, download, range and deletion handler before returning contents or signed access. Keep private media outside public web roots and service-worker caches.

## SP1 migration and development

- The API refuses automatic migration of a version 1 database. With the API stopped, take a backup of an explicitly identified **synthetic Daymote SP1** database and run `python -m backend.admin --db <path> migrate-sp1`. The transaction verifies the expected layout, assigns one owner, imports captures and tombstones into the canonical memory store at schema version 5, and clears old sessions. Re-running on the migrated database keeps its owner ID. Shared environment bearers are retired. Never point these commands at DropI.
- Local SP1 queues used credential-derived keys and have no verified owner ID. Their rows stay in their original local storage and remain outside SP2.1 sync. Preserve any SP1 fixtures needed for explicit recovery before an upgrade.
- Browser HTTP development requires `DAYMOTE_SECURE_COOKIE=false` and an exact loopback origin. For disposable native LAN debugging only, use `python -m backend.run --lan-debug <private-ipv4> --lan-provision phone` or `--lan-provision capture`. The explicit action prints one one-hour credential and uses a fresh temporary database with browser sign-in disabled by configuration. Release Android still requires HTTPS and rejects redirects.
