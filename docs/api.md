# Daymote Memory API

SP2.3 makes `/api/v1/memories` the canonical resource and SP2.4 makes it the only capture and journal API. The predecessor `/api/v1/captures` routes are retired and return `404`. Serve it on the configured Daymote origin. `GET /health` is public liveness and returns `{"status":"ok"}`. All `/api/v1` responses use `Cache-Control: no-store`. Request validation errors omit submitted fields, values, credentials and private content. See the [authentication contract](auth-contract.md), [storage contract](memory-contract.md) and [client contract](client-contract.md).

## Routes and permissions

| Method and path | Owner browser | Phone bearer | Wear or Shortcut bearer | Success |
| --- | --- | --- | --- | --- |
| `POST /api/v1/memories` | Full record | Full record | Receipt only | `201` new, `200` identical replay |
| `GET /api/v1/memories` | Read | Read | Denied | `200` paged result |
| `GET /api/v1/memories/{id}` | Read | Read | Denied | `200` ready record |
| `POST /api/v1/memories/{id}/revisions` | Edit | Edit | Denied | `201` manual revision |
| `GET /api/v1/memories/{id}/revisions/{revision_id}` | Read | Read | Denied | `200` manual or accepted revision |
| `DELETE /api/v1/memories/{id}` | Delete | Denied | Denied | `204` empty |

Browser reads require the session cookie and `X-CSRF-Token`. Browser mutations also require the configured `Origin`. Supplying an Authorization header selects device authentication. The server takes the owner from the authenticated principal and never from a client field. Denied operations reveal no memory or revision data.

## Create and replay

Use `Content-Type: application/json` and send a stable client UUID. This synthetic request shows the smallest text payload.

```http
POST /api/v1/memories
Content-Type: application/json

{"id":"694d5608-c9b4-4ae8-8a97-d55a45077007","capture_method":"text","source":"web","captured_at":"2026-11-29T00:00:00+03:00","original_text":"Synthetic thought"}
```

The DTO validates the original fields, source, offset, zone, and optional manifest described in the storage contract. For dictation, provide `original_transcript` or ordered `transcript_segments`. The server joins accepted segments with one newline and retains the exact segments and original transcript. Use the optional `initial_review` object with `text` or `note` to capture a reviewed snapshot atomically at version 1 while preserving the original. It is part of the initial fingerprint. With no initial review, a new memory starts at version 0.

The capture-only response DTO always exposes these three fields.

```json
{
  "id": "694d5608-c9b4-4ae8-8a97-d55a45077007",
  "captured_at": "2026-11-28T21:00:00.000000Z",
  "received_at": "2026-11-29T10:00:00.231000Z"
}
```

An owner or phone receives those fields plus `capture_method`, `source`, `capture_offset_minutes`, `capture_zone`, all original text, transcript and note fields, `transcript_segments`, `original_audio_asset_id`, `assets`, `state`, `version` and nullable `current_revision`. Ready asset metadata includes ID, kind, display filename, MIME type, size, source media timestamp and state. Owner IDs, private storage keys, digests and AI proposal records stay server-side.

All returned UTC instants use a `Z` suffix and exactly six fractional digits. A numeric input offset is preserved separately. Canonicalizing the input instant preserves replay equivalence when offset and zone metadata stay equivalent. `received_at` records the first successful insert and survives subsequent retries.

If a reply is lost, retry the same UUID and immutable payload. An identical replay returns the current authorized representation, including later manual edits for readers, or the same minimal receipt for a capture-only device. A different payload with the same UUID conflicts. Tombstoned IDs stay deleted. A capture client should verify the response status, the matching ID and normalized capture instant, and a parseable receipt time before clearing its pending row.

## Item reads, pages and revisions

Read a ready record by UUID. For a journal query, pass either `day=YYYY-MM-DD` or both `from_day` and `to_day`. The range is inclusive and spans at most 31 calendar days. `limit` defaults to 50 and accepts 1–100. The result contains `journal_zone`, `from_day`, `to_day`, `items` in ascending `(captured_at, id)` order, and `next_cursor` or null. For example, request `GET /api/v1/memories?from_day=2026-11-28&to_day=2026-11-30&limit=20`. Use the returned cursor verbatim with the same dates. Cursors are signed and bound to the owner, zone and bounds. A zone or owner-secret change requires a fresh page. Refresh from the first page to see late arrivals that sort before a cursor already used.

Write a manual revision with a new UUID, the current `expected_version`, and at least one of `text` or `note`. It is a complete display and note snapshot. An omitted field is null and the originals remain separately available.

```json
{"id":"472e07b6-ed05-440c-8853-25dab4d3a14b","expected_version":0,"text":"Revised synthetic thought"}
```

The response has `id`, `kind`, `provenance`, `input_version`, nullable `source_revision_id`, `result_version`, UTC `created_at`, and nullable `text` and `note`. A duplicate revision ID or stale version returns `409 revision_conflict`. After a lost revision reply, read the revision by its UUID before deciding whether to retry. Use the item head and `source_revision_id` to follow accepted history. The HTTP write route accepts manual revisions only.

An owner deletion records a tombstone even for an unseen ID and returns `204` on repeat. Since SP3.1 it also removes the memory's private original and staging files; any file that cannot be removed immediately is cleaned by the next startup reconciliation. Reading the deleted item or its revisions returns a missing response. Delete requests require an empty body.

## Error contract and bounds

| Status | JSON `detail` | Meaning |
| --- | --- | --- |
| `400` | `unexpected_request_body` | Nonempty delete body |
| `401` | `unauthorized` | Missing, invalid, expired, revoked or foreign credential |
| `403` | `insufficient_scope`, `invalid_csrf_token`, `origin_not_allowed` | Operation or browser request denied |
| `404` | `memory_not_found`, `revision_not_found` | Missing or excluded from the caller's readable scope |
| `409` | `memory_id_conflict`, `memory_deleted`, `revision_conflict` | Initial payload mismatch, tombstone, or stale or duplicate revision. Capture-only create always uses `memory_id_conflict` for a rejected ID. |
| `413` | `request_too_large` | Body exceeds 262,144 bytes, including streamed input |
| `415` | `unsupported_media_type` | POST requires JSON |
| `422` | `invalid_request`, `invalid_cursor`, `media_upload_unavailable` | Invalid fields, dates, UUIDs or Unicode, invalid pagination cursor, or a well-formed attachment manifest awaiting SP3 |

Original and revision text fields are bounded to 40,000 characters each. Dictation accepts at most 40 segments and a 40,000-character combined transcript. Unknown input fields fail validation. The request body limit applies across all fields in one request. Each asset manifest accepts at most eight declarations.

## SP3 media extension

SP2.3 validates the typed `assets` manifest and rejects a valid attachment-bearing create with `422 media_upload_unavailable` before persistence. An empty media manifest fails validation. Clients treat that response as a terminal rejection and keep the local copy for explicit recovery. The SP3 extension enables the same `POST /api/v1/memories` DTO with a nonempty manifest. First declaration returns `201` and an identical pending replay returns `200`, with `id`, `captured_at`, `received_at`, `state: "pending"` and `assets` containing only the declared asset IDs and their states. The upload and finalization handlers then bind each asset to the authenticated owner, memory and authorized uploader and store bytes through the SP3.1 service described in the [media contract](media-contract.md). They must call `MediaPolicy.check_manifest` before accepting a manifest. Pending memories stay outside ordinary reads. A ready acknowledgement requires durable promotion and integrity verification. SP3 also owns the recoverable file cleanup work coordinated with the metadata tombstone.

## Retired capture bridge

SP2.4 removed the loopback `/api/v1/captures` projection, its `DAYMOTE_ENABLE_CAPTURE_BRIDGE` flag and the `legacy_capture_replays` fingerprint table. Schema version 5 drops that table. Setting the old flag has no effect. Web, Android phone and Wear clients convert queued legacy rows to canonical payloads before sending, as described in the [client contract](client-contract.md). A legacy row created through the bridge replays to the same memory with a `200` because the bridge already stored the canonical fingerprint. A row imported by the version 4 migration with reviewed text conflicts and stays local for explicit recovery.
