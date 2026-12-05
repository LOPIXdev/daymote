# Daymote Memory API

SP2.3 makes `/api/v1/memories` the canonical resource and SP2.4 makes it the only capture and journal API. The predecessor `/api/v1/captures` routes are retired and return `404`. Serve it on the configured Daymote origin. `GET /health` is public liveness and returns `{"status":"ok"}`. All `/api/v1` responses use `Cache-Control: no-store`. Request validation errors omit submitted fields, values, credentials and private content. See the [authentication contract](auth-contract.md), [storage contract](memory-contract.md) and [client contract](client-contract.md).

## Routes and permissions

| Method and path | Owner browser | Phone bearer | Wear or Shortcut bearer | Success |
| --- | --- | --- | --- | --- |
| `POST /api/v1/memories` | Full record, or media receipt while pending | Full record, or media receipt while pending | Receipt only (media receipt with attachments) | `201` new, `200` identical replay |
| `GET /api/v1/memories` | Read | Read | Denied | `200` paged result |
| `GET /api/v1/memories/{id}` | Read | Read | Denied | `200` ready record |
| `POST /api/v1/memories/{id}/revisions` | Edit | Edit | Denied | `201` manual revision |
| `GET /api/v1/memories/{id}/revisions/{revision_id}` | Read | Read | Denied | `200` manual or accepted revision |
| `DELETE /api/v1/memories/{id}` | Delete | Delete | Denied | `204` empty |
| `PUT /api/v1/memories/{id}/assets/{asset_id}/content` | Any pending memory | Memories it declared | Memories it declared | `201` stored, `200` identical replay |
| `GET /api/v1/memories/{id}/status` | Any | Own pending uploads and any ready memory | Memories bound to it | `200` media receipt |
| `POST /api/v1/memories/{id}/finalize` | Any | Own pending uploads and any ready memory | Memories bound to it | `200` verified ready receipt |
| `GET`/`HEAD /api/v1/memories/{id}/assets/{asset_id}/content` | Read | Read | Denied | `200` or `206` original bytes |
| `GET /api/v1/ai/status` | Refine | Denied | Denied | `200` configuration status |
| `POST /api/v1/memories/{id}/refinements` | Refine | Denied | Denied | `201` new outcome, `200` replay, `202` pending replay |
| `GET /api/v1/memories/{id}/refinements/{request_id}` | Refine | Denied | Denied | `200` request state |
| `POST /api/v1/memories/{id}/refinements/{request_id}/accept` | Refine | Denied | Denied | `201` accepted revision, `200` replay |
| `POST /api/v1/memories/{id}/refinements/{request_id}/reject` | Refine | Denied | Denied | `200` rejected request |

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

Both journal views consume the same ready item and day page. The accepted head is the current_revision field, paired with version. View selection is local to the client. Date and ordering are based on capture time. Pending and failed-upload memories reject revision writes. [Journal contract](journal-contract.md)

Read a ready record by UUID. For a journal query, pass either `day=YYYY-MM-DD` or both `from_day` and `to_day`. The range is inclusive and spans at most 31 calendar days. `limit` defaults to 50 and accepts 1–100. The result contains `journal_zone`, `from_day`, `to_day`, `items` in ascending `(captured_at, id)` order, and `next_cursor` or null. For example, request `GET /api/v1/memories?from_day=2026-11-28&to_day=2026-11-30&limit=20`. Use the returned cursor verbatim with the same dates. Cursors are signed and bound to the owner, zone and bounds. A zone or owner-secret change requires a fresh page. Refresh from the first page to see late arrivals that sort before a cursor already used.

Write a manual revision with a new UUID, the current `expected_version`, and at least one of `text` or `note`. It is a complete display and note snapshot. An omitted field is null and the originals remain separately available.

```json
{"id":"472e07b6-ed05-440c-8853-25dab4d3a14b","expected_version":0,"text":"Revised synthetic thought"}
```

The response has `id`, `kind`, `provenance`, `input_version`, nullable `source_revision_id`, `result_version`, UTC `created_at`, and nullable `text` and `note`. A duplicate revision ID or stale version returns `409 revision_conflict`. After a lost revision reply, read the revision by its UUID before deciding whether to retry. Use the item head and `source_revision_id` to follow accepted history. The revision write route accepts manual revisions only. AI proposals and their acceptance use the refinement routes below.

An owner or phone deletion records a tombstone even for an unseen ID and returns `204` on repeat. The phone gained the delete grant in SP4.3. Since SP3.1 it also removes the memory's private original and staging files; any file that cannot be removed immediately is cleaned by the next startup reconciliation. Reading the deleted item or its revisions returns a missing response. Delete requests require an empty body.

## Error contract and bounds

| Status | JSON `detail` | Meaning |
| --- | --- | --- |
| `400` | `unexpected_request_body` | Nonempty delete body |
| `401` | `unauthorized` | Missing, invalid, expired, revoked or foreign credential |
| `403` | `insufficient_scope`, `invalid_csrf_token`, `origin_not_allowed` | Operation or browser request denied |
| `404` | `memory_not_found`, `revision_not_found`, `asset_not_found`, `refinement_not_found` | Missing, deleted, not yet readable, or outside the caller's scope |
| `409` | `memory_id_conflict`, `memory_deleted`, `revision_conflict`, `asset_id_conflict` | Initial payload mismatch, tombstone, stale or duplicate revision, or an asset ID already declared elsewhere. Capture-only create always uses `memory_id_conflict` for a rejected ID. Media `409` codes are listed below. AI refinement adds `refinement_id_conflict`, `refinement_busy` and `refinement_not_acceptable`. |
| `413` | `request_too_large` | JSON or empty-body route over 262,144 bytes, including streamed input, or a media upload over 80 MiB |
| `415` | `unsupported_media_type` | POST requires JSON |
| `422` | `invalid_request`, `invalid_cursor`, `media_limit_exceeded`, `not_refinable`, `source_too_large` | Invalid fields, dates, UUIDs or Unicode, invalid pagination cursor, a manifest over the media policy limits, or a refinement source that is missing or over 12,000 characters |
| `503` | `ai_disabled` | AI refinement is not configured. No request is recorded |

Original and revision text fields are bounded to 40,000 characters each. Dictation accepts at most 40 segments and a 40,000-character combined transcript. Unknown input fields fail validation. The request body limit applies across all fields in one request. Each asset manifest accepts at most eight declarations.

## AI refinement (SP6.2)

Owner browser session only, with cookie, CSRF and Origin. Phone and capture-only credentials receive `403 insufficient_scope`. `GET /api/v1/ai/status` returns `enabled`, `reason` (`configured`, `not_configured` or `invalid_configuration`), `provider`, `model` and `prompt_version`. [AI contract](ai-contract.md)

Request a refinement with a client UUID, the current accepted version and an optional source:

```json
{"id":"0d6f5c43-6a43-4c4a-9f27-1f4a8d6c2b19","expected_version":1,"source":"current"}
```

`source` is `original` (default: the original text or transcript) or `current` (the accepted head text, otherwise the original). The call is synchronous and bounded by the configured provider timeout.

**Response.** Every refinement response, including a replay, is the stored request:
- identity and source: `id`, `memory_id`, `state`, `source`, `input_version`, nullable `source_revision_id`;
- provenance: `provider`, `model`, `prompt_version`;
- times: UTC `started_at`, nullable `finished_at` and `decided_at`;
- outcome: nullable `failure`, nullable `proposal` (`id`, `text`, `note`), `acceptable`, nullable `accepted_revision_id`;
- usage: nullable `latency_ms`, `input_tokens` and `output_tokens`.

`state` is one of `pending`, `proposed`, `unchanged`, `failed`, `rejected`, `accepted` or `interrupted`. A provider or validation failure is a terminal `failed` state in a `201` response, not an HTTP error. The journal is unchanged in every case.

**Reconciliation.** Replaying the same request ID never calls the provider again. It returns the stored state with `200`, or `202` while pending. Reusing an ID with another memory, version or source returns `409 refinement_id_conflict`. A stale `expected_version` returns `409 revision_conflict` before any call. A second concurrent call returns `409 refinement_busy`. Read a request with `GET /api/v1/memories/{id}/refinements/{request_id}` after a lost reply.

**Decisions.**
- Accept with `{"revision_id":"<new UUID>","expected_version":<current>}`. The server writes an `accepted` revision with the proposal's exact text and note and `owner_acceptance` provenance. The response is the revision shape above. A replay with the same `revision_id` returns `200`. A changed version or head returns `409 revision_conflict`. A request that is not `proposed` returns `409 refinement_not_acceptable`.
- Reject with an empty body. It is idempotent and leaves the accepted text unchanged.
- Proposals stay hidden from item reads and from `GET .../revisions/{revision_id}`.

## Media transfer (SP3.2)

One flow carries attachments: declare, upload each original as a raw body, finalize. Bytes are never sent as JSON or base64. Storage, lifecycle and limits are in the [media contract](media-contract.md).

**1. Declare.** `POST /api/v1/memories` with a nonempty `assets` manifest. Each declaration carries the client asset UUID, `kind`, `display_filename`, `mime_type`, `size_bytes` and the client-computed lowercase `sha256`. There is no unverified path: the client hashes each file before declaring it. The manifest must pass the policy (size per kind, at most 8 assets, 160 MiB per memory), otherwise `422 media_limit_exceeded`. `initial_review` is not accepted with attachments. While any asset is pending, every caller receives the media receipt below, `201` first and `200` on identical replay. The memory stays out of day lists and item reads until every asset is ready.

```json
{"id":"…","captured_at":"2026-12-01T09:00:00.000000Z","received_at":"2026-12-01T09:00:01.120000Z","state":"pending",
 "assets":[{"id":"…","state":"pending","failure":null,"size_bytes":20064,"sha256":"…"}]}
```

Asset `state` is `pending`, `staging`, `failed` (with `failure`: `size_mismatch`, `digest_mismatch`, `type_mismatch`, `too_large`, `write_failed` or `interrupted`) or `ready`. The receipt contains no filenames, MIME types, storage keys or paths.

**2. Upload.** `PUT /api/v1/memories/{memory_id}/assets/{asset_id}/content`, with `Content-Type` exactly the declared MIME type and the original bytes as the body. `Content-Length` is optional; when present it must equal the declared size. Chunked bodies are accepted. The server counts actual bytes and stops reading one chunk past the declared size whatever the headers claim. The route body limit is 80 MiB instead of the 256 KiB JSON limit, and one upload must finish within 10 minutes. The server streams into private staging, requires the exact declared size and SHA-256 and a matching container signature, renames atomically, commits the ready state, and only then replies:

```json
{"memory_id":"…","asset_id":"…","state":"ready","size_bytes":20064,"sha256":"…","memory_state":"pending"}
```

`201` means newly stored. `200` confirms identical incoming bytes and a verified stored original. The client compares `size_bytes` and `sha256` with its local file. After a lost reply, it can repeat the same request. Different bytes give `409 asset_conflict`, and an unavailable stored original gives `500 original_unavailable`. A rejected upload for a pending asset leaves it retryable with the correct bytes. A memory becomes ready in the transaction that stores its last asset.

**3. Finalize.** `POST /api/v1/memories/{memory_id}/finalize` with an empty body returns `200` and a media receipt with `state: "ready"` once every asset is ready and the stored originals pass a bounded signature, size and SHA-256 check. Incomplete uploads return `409 media_incomplete`. Missing or corrupt originals return `500 original_unavailable`. Finalization is idempotent. Clients release a staged original after an exact finalize receipt or explicit local discard. `GET /api/v1/memories/{memory_id}/status` returns the same shape for progress and resume decisions. A ready status reflects metadata.

**Pending-upload authority.** Declaring attachments binds uploads to the declaring device ID or owner session. The owner session may act on any memory, and an owner replay preserves the device binding. Only the bound device can upload or see pending manifests. Unbound phones receive `403 upload_not_authorized` for pending status or finalize. Unbound capture-only devices receive the same `404` as for a missing record. Phones can read or finalize any ready memory. An exact declaration replay by a replacement device of the same role resumes the job after the old device is revoked or expires, including a ready memory whose finalization reply was lost. An exact attempt to replace an active device, different role, or owner-bound declaration returns `403 upload_not_authorized`. A changed payload returns `409` and leaves the binding intact. Browser-owned and legacy unbound media can be continued by the owner session. Every replacement must know the complete initial payload and exact attachment digests.

**Reading originals.** `GET` and `HEAD /api/v1/memories/{memory_id}/assets/{asset_id}/content` require the media-read grant (owner session and phone). Capture-only devices get `403 insufficient_scope`, and pending, failed or deleted assets get `404 asset_not_found`. The service verifies size, SHA-256 and signature for the original before responding. Missing or corrupt originals give `500 original_unavailable`. Responses carry `Content-Type`, `Content-Length`, `Accept-Ranges: bytes`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin` and `Content-Disposition: inline` with an ASCII-safe `filename` and an RFC 5987 `filename*`. A single `Range: bytes=start-end`, `bytes=start-` or `bytes=-suffix` gives `206` with `Content-Range`. The end is clamped to the size. Invalid or multiple byte ranges give `416` with `Content-Range: bytes */size`. Other range units are ignored. `HEAD` returns the same status and headers without a body. Browser sessions must send `X-CSRF-Token` on reads. SP5 playback uses script-mediated requests.

| Status | Media `detail` | Meaning |
| --- | --- | --- |
| `403` | `upload_not_authorized` | Exact declaration replay by an ineligible replacement, or a phone accessing a pending upload bound to another principal |
| `404` | `asset_not_found` | Missing, deleted, not bound to a capture-only caller, or not yet readable |
| `408` | `upload_timeout` | The upload did not finish within its deadline; the asset becomes `failed: interrupted` |
| `409` | `upload_in_progress`, `upload_superseded`, `asset_conflict`, `media_incomplete` | Another attempt is active; this attempt was taken over; different bytes for a ready asset; finalize before all assets are ready |
| `413` | `media_too_large`, `request_too_large` | Declared size above the kind limit; body above the route limit |
| `415` | `unsupported_media_type`, `type_mismatch` | Missing or different `Content-Type`; signature does not match the declared type |
| `422` | `size_mismatch`, `digest_mismatch` | Bytes differ from the manifest |
| `500` | `original_unavailable` | A ready original is missing or damaged on the server |
| `503` | `write_failed` | Local write, flush, rename or source stream failure |
| `507` | `quota_exceeded`, `insufficient_storage` | Total or staging quota, or free-space reserve |

Owner deletion during an upload records the tombstone, removes staged and final files, and makes the in-flight upload end with `404 asset_not_found` without resurrecting anything.

## Retired capture bridge

SP2.4 removed the loopback `/api/v1/captures` projection, its `DAYMOTE_ENABLE_CAPTURE_BRIDGE` flag and the `legacy_capture_replays` fingerprint table. Schema version 5 drops that table. Setting the old flag has no effect. Web, Android phone and Wear clients convert queued legacy rows to canonical payloads before sending, as described in the [client contract](client-contract.md). A legacy row created through the bridge replays to the same memory with a `200` because the bridge already stored the canonical fingerprint. A row imported by the version 4 migration with reviewed text conflicts and stays local for explicit recovery.
