# Daymote client contract

SP2.4 moves the web, Android phone and standalone Wear clients onto the canonical [Memory API](api.md). This document describes what each client sends, when it may clear local state, and how pending rows written by earlier clients are migrated. The server rules are in the [storage contract](memory-contract.md) and the [authentication contract](auth-contract.md).

## Capture payloads

A draft receives its UUID and capture instant at the first keystroke or the first speech round. Both stay fixed across edits, retries, app restarts and credential replacement. Clients send capture time as UTC with a `Z` suffix and at most six fractional digits. They do not send `capture_offset_minutes` or `capture_zone` yet, because a zone name the server does not know would make a capture permanently rejected. That choice is an open SP4/SP5 decision.

| Client | Text capture | Dictation |
| --- | --- | --- |
| Web (`web/src/memories.ts` `textMemory`) | `capture_method: "text"`, `source: "web"`, `original_text` | Not offered |
| Android phone (`CaptureEditor.payload`) | `text`, `android`, `original_text` | `dictation`, `android`, `transcript_segments` with every accepted recognition round in order |
| Wear (`WatchReview.payload`) | `text`, `wear`, `original_text` | `dictation`, `wear`, `transcript_segments` with the single accepted result |

The phone joins rounds in the editable display text with a space where needed, as before (SF.1). The original transcript is always the segments joined with one newline. Cancelled, failed, empty and stale recognition results never become segments. When the reviewed display text differs from the original, the client adds `initial_review: {"text": ...}`. The server stores it as revision 1 and keeps the original separate. The Kotlin shells cap dictation at 40 segments and a 10,000 code point original. All clients keep the inherited 10,000 code point limit for typed and reviewed text, below the server's 40,000.

The shared Kotlin models live in `android/core/src/main/kotlin/dev/lopix/daymote/core/Memory.kt` (`CaptureDraft.text`, `CaptureDraft.dictation`, `MemoryCreate`, `CaptureReceipt`, `MemoryRecord`, `RevisionRecord`, `MemoryPage`). Web types are in `web/src/memories.ts`.

## Acknowledgement before removal

A pending row is removed only after a `200` or `201` whose body acknowledges that exact payload.

- Capture-only devices (Wear, Shortcut) require a receipt with the same `id` and capture instant, and a parseable `received_at`.
- Owner browser and phone require the full record to match `id`, capture instant, `capture_method`, `source`, `original_text`, the joined `original_transcript`, `transcript_segments` and `original_note`, with `state: "ready"` and a version of at least 1 when an initial review was sent. A replay after a later edit is accepted, because the fingerprint check on the server already proved that the initial review matched.

Implementations: `createMemory` in `web/src/records.ts`, `CaptureApi.create` and `MemoryRecord.acknowledges` in Kotlin. A redirect, unparseable body, mismatched record or timeout leaves the row pending. These rules cover text and dictation. Attachment-bearing declarations return the pending media receipt and are acknowledged only by a matching finalize receipt ([API](api.md#media-transfer-sp32)); SP3.3 adds that to the client queues.

## Retry, pause and terminal states

| Outcome | Web queue (`useQueue`, `terminalReason`) | Native outbox (`drainQueue`) |
| --- | --- | --- |
| Network error, timeout, invalid or mismatched acknowledgement | Keep pending, exponential retry while visible and online | `NETWORK` or `UNCONFIRMED`, WorkManager backoff |
| `408`, `425`, `429`, `5xx` | Keep pending and retry | `SERVER`, backoff |
| `401`, `403`, or an enrollment probe for another owner or role | Session expires, rows stay, sign-in required | `AUTH`, the whole scope pauses until the user retries after fixing the connection |
| `409 memory_deleted` | Blocked: "This entry was deleted on the server." | `DELETED`, terminal |
| `409 memory_id_conflict` | Blocked: "The server already has a different entry with this ID." | `CONFLICT`, terminal |
| `400`, `413`, `415`, `422` (including `media_limit_exceeded`) | Blocked: "The service rejected this entry." | `REJECTED`, terminal |

Terminal rows stay visible with copy actions until the user explicitly discards them. Manual retry on Android still replaces delayed work (SF.3).

## Scope and isolation

The web queue key is `v2:<origin>:<owner_id>` and the native scope is the SHA-256 of the canonical API URL and owner ID. A rotated owner secret or a replacement device credential for the same owner and destination keeps the queue. Another owner or destination selects a different, initially empty queue. Rows never move between scopes, including during migration.

## Reads and revisions

The web timeline and the phone's Today pane read one journal day with `GET /api/v1/memories?day=YYYY-MM-DD&limit=100` and follow `next_cursor` for at most 20 pages. Pages must echo the requested day and keep one journal zone. The web client uses the zone the server reports to compute "today" and to group local pending rows. Unacknowledged local rows from the selected day replace their server copy in the timeline and show `Pending` or `Needs attention`. Pending rows from other days are listed separately. The phone keeps its single bounded retry for an interrupted first read (SF.2).

An edit is a complete manual snapshot: `{id, expected_version, text, note}`. The current note is carried forward so an edit never erases it. The revision UUID is reused only for an identical retry of the same text at the same version. After a network failure, unverifiable reply or `409 revision_conflict`, the client reads `GET /memories/{id}/revisions/{revision_id}`. If that revision exists with the submitted text and note, the edit succeeded. Otherwise the original error is reported. On a real conflict the web reloads the day and keeps the user's draft text in the editor.

Copy actions copy the exact display text. The web "Copy day" joins the day's display texts with a blank line in timeline order.

## Legacy queue migration

Clients built before SP2.4 queued the inherited payload `{id, raw_text, text?, captured_at, source, input_type}`. The conversion is defined once in [`docs/contracts/legacy-queue-conversion.json`](contracts/legacy-queue-conversion.json), which the backend, web and Kotlin tests all load.

- `input_type: "text"` becomes `capture_method: "text"` with `original_text = raw_text`. `"voice"` becomes `dictation` with `original_transcript = raw_text` and no segments, because the old clients did not keep segment boundaries.
- `initial_review.text` is added only when `text` is present and differs from `raw_text`.
- `id`, `source` and the `captured_at` string are kept. No zone or offset is added.
- Anything else, including unknown keys, an unknown input type, a malformed UUID or a non-microsecond timestamp, is not converted.

Web: IndexedDB `daymote.pending` version 2 replaces the `creates` store with `memories` (key `[owner, memory.id]`) and `quarantine`. The upgrade runs inside the versionchange transaction, so it either converts every row or leaves version 1 intact. Owner keys and blocked reasons are kept. Unconvertible rows are copied verbatim into `quarantine` and never sent. The timeline shows them for the signed-in owner with "Copy saved data" and a confirmed "Remove unreadable copy".

Android: `daymote_outbox.db` version 2 rewrites each `pending.body` in the `SQLiteOpenHelper` upgrade transaction and keeps scope, ID, order and failure state. Unconvertible rows move to the `quarantine` table and are never drained. `SqliteQueue.quarantined(scope)` and `discardQuarantined(scope, ids)` are the explicit recovery path. The phone and Wear shells do not show quarantined rows yet; that UI is an SP4 decision.

What happens on the first send after migration:

| Server state for the ID | Result |
| --- | --- |
| Unknown | `201`, normal delivery |
| Created through the SP2.3 bridge before a reply was lost | `200` with the original receipt, acknowledged once |
| Imported by the version 4 migration, no reviewed text | `200`, acknowledged |
| Imported by the version 4 migration with reviewed text | `409 memory_id_conflict`, kept locally as `Needs attention` for copy and explicit discard |
| Deleted | `409 memory_deleted`, kept locally until discarded |

Queues written by SP1 clients used credential-derived scopes without a verified owner. They remain isolated under their old keys and are never sent. No DropI data is involved; the predecessor used different database and store names.
