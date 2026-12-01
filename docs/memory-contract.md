# Memory data contract

SP2.2 established the canonical memory model. SP2.3 migrated it to SQLite schema version 4 and exposed the [Memory API](api.md). SP2.4 retires the capture bridge with schema version 5. The server derives the owner from the authenticated SP2.1 principal. Storage methods require that owner for every memory, revision, asset and tombstone operation. There is one owner per installation. Separate Daymote databases can use the same client UUID without sharing records.

## Memories and initial creation

| Field | Type and meaning |
| --- | --- |
| `owner_id`, `id` | Non-null text. The existing owner ID and client-generated UUID form the primary key. UUIDs are normalized to lowercase hyphenated form. |
| `capture_method`, `source` | Non-null text. Method is `text`, `dictation`, `media_import` or `audio_recording`. Source is `web`, `android`, `wear`, `ios_shortcut` or `windows`. Source describes provenance. Authorization comes from the principal. |
| `captured_at`, `received_at` | Non-null UTC text with a `Z` suffix and six fractional digits. `captured_at` comes from the capture or import action. `received_at` is the server timestamp of the first successful insert. |
| `capture_offset_minutes`, `capture_zone` | Nullable integer and IANA zone name. A numeric offset in the submitted timestamp is retained. Canonical UTC input ending in `Z` can carry a separate capture offset. `Z` or `-00:00` without offset metadata leaves the offset null. A supplied zone must agree with any known offset at the capture instant. |
| `original_text`, `original_transcript`, `original_note` | Nullable, independent text fields. Accepted values preserve exact Unicode, whitespace and line endings. Text capture requires original text and dictation requires a transcript. Media-only records keep text and transcript null when absent. |
| `transcript_segments` | Non-null ordered JSON array of exact accepted segments. An empty array also supports a single supplied transcript without segment boundaries. |
| `original_audio_asset_id` | Nullable UUID derived from the single attachment marked as original audio. It references an audio asset in the same memory. A transcript can exist without this reference. |
| `state`, `version` | Non-null `pending` or `ready` and an integer accepted revision version starting at zero. The active revision ID is derived from that version when present. |
| `create_hash` | Internal 32-byte SHA-256 digest of the canonical initial input. The digest is excluded from returned memory records. |

Completed multi-round dictation keeps every accepted segment in the user's accepted order. The original transcript is the exact segments joined with one newline between segments. Segment contents keep their existing line endings, spaces and Unicode. A supplied combined transcript must equal that join. Cancelled and unaccepted recognition passes stay outside the manifest. A later manual correction or AI proposal uses revisions. An audio recording requires an explicit original audio asset declaration.

Creation and its attachment manifest commit in one immediate transaction. The fingerprint includes immutable fields and the manifest sorted by asset UUID. Replaying equivalent UTC input requires the same capture offset and zone metadata. The original UUID, receipt time and private asset keys survive an exact replay, and the result reflects the current readiness and revision pointer. Different initial input conflicts before mutation. Media metadata, original text or transcript, the initial note, capture time and receipt time are immutable through revisions and retries.

## Attachments and visibility

| Field | Type and meaning |
| --- | --- |
| `owner_id`, `memory_id`, `id` | Non-null text. The stable client asset UUID is unique per owner among live assets. Owner and parent memory form a composite foreign key. SP3 operations must address the owner, parent and asset together. |
| `kind`, `mime_type` | Non-null text. Per-kind allowlists accept JPEG, PNG and WebP images, AAC, MP4, MPEG, Ogg, WAV and WebM audio MIME types, and MP4 or WebM video. Byte-level format and playback checks belong to SP3 and later integration. |
| `display_filename` | Non-null text, 1–255 characters with no path separators, drive prefix syntax or control characters. It serves as display metadata. |
| `size_bytes`, `sha256` | Non-null positive SQLite integer and lowercase 64-digit SHA-256 hex digest. Version 3 validates up to eight declarations per memory. SP3 adds byte budgets. |
| `media_timestamp` | Nullable text up to 128 characters. Stores a claimed source media timestamp separately from the capture/import time and may contain an unzoned metadata value. |
| `storage_key`, `original_audio`, `state` | Non-null server-generated opaque key, integer boolean and `pending` or `ready`. The key is private storage metadata. At most one audio asset can be the original recording for a memory. |

A declared attachment starts pending. A memory with any declared attachments starts pending even when it contains text. A text or dictation memory without attachments starts ready. Media import needs a nonempty manifest. Pending rows are accessible to internal status workflows and excluded from journal and normal item reads. The last verified attachment promotes the memory in the same transaction. `mark_asset_ready` checks measured size and digest against the manifest and is reserved for a trusted caller after durable file promotion in SP3. Current tests simulate that metadata transition with synthetic values. SP3 owns file persistence, signature checks, bounded transfer, per-device authority for pending captures, retry and crash recovery.

Explicit deletion atomically removes the memory, assets and revisions by owner and cascades through foreign keys. It records an owner-scoped, ID-only tombstone even if the memory never arrived. Replay cannot resurrect that ID and pending finalization cannot attach to a deleted parent. SP3 must coordinate retirement of file bytes and staging objects durably. Backups taken before deletion can still contain the removed data.

## Revision history

Revision rows are immutable and keyed by owner, memory and revision UUID. Each row stores a kind, provenance, server UTC creation time, nullable display text and note, expected input version, and a source revision UUID when the input version is above zero. Versions advance only through a manual write or acceptance. A manual write stores an owner-authored display and note snapshot. An AI proposal stores its generator provenance and source version without advancing the accepted version. Acceptance creates a new row that references the proposal and copies its exact snapshot. An omitted text or note in a snapshot is null and the original fields remain available.

The expected version must equal the current accepted version in the write transaction. A proposal can be accepted only for its original memory and unchanged source version. Stale writes, changed proposal inputs and duplicate revision IDs conflict. Proposals are retained as history. The original content, capture timestamps and attachment declarations remain immutable. Pending memories reject revisions.

## Journal day and paging

`DAYMOTE_JOURNAL_ZONE` defaults to `Europe/Istanbul` and must resolve to an IANA zone at startup. A journal day includes the instants whose capture time falls on that date in the selected zone. Queries use half-open UTC ranges derived from local dates. DST may shorten or lengthen a day. A skipped date has no range, and a rollback across midnight can produce disjoint ranges. Inside a day, order is ascending by UTC `captured_at` and then by UUID. The partial `ready_memories_by_day` index serves owner-scoped range and keyset queries.

The page size defaults to 50 and accepts 1–100. The internal cursor is bound to the owner, journal zone and date, and carries the last UTC capture instant and UUID. Changing zones requires a fresh page. Changing the selected zone can regroup history, while travelling with the same selected zone keeps the journal grouping stable. Capture-zone metadata records the original context. Late and offline captures appear on their capture day, including before a page already viewed. An explicitly refreshed first page includes those insertions. Clock-skewed captures are ordered by the submitted valid instant and keep their independent server receipt time. File imports default to the action time. Embedded media timestamps stay as metadata and do not assign a journal date.

## Upgrade and API cutover

Schema version 3 added strict memory tables, composite foreign keys and transactional constraints alongside the existing owner, session, device and capture tables. Version 2 upgrades in place after the expected layout and ownership references pass validation. Version 1 still requires the explicit isolated Daymote `migrate-sp1` command. Fresh databases initialize directly and unrecognized layouts or versions fail without dropping their contents. A rollback to an earlier runtime uses a separate pre-upgrade copy. Test upgrades and restores use synthetic Daymote fixtures. The backup tool verifies SQLite integrity and foreign keys on each copy.

Version 4 imported retained Daymote capture rows and tombstones into the canonical table set in one transaction. It preserves owner, UUIDs, originals and first receipts. A voice capture becomes a transcript. An edited row's current display value becomes a manual revision with `legacy_capture_import` provenance and the first receipt as a deterministic timestamp. The old schema had no last-edit timestamp, original numeric offset, capture zone, or recoverable initial reviewed text after later edits. The canonical fingerprint of an imported row covers its reconstructable original fields. Overlap between an old live record and a canonical record or tombstone aborts the migration and preserves the original database. The legacy content tables are dropped only when reconciliation succeeds.

Version 5 (SP2.4) drops the `legacy_capture_replays` fingerprint table that served the retired `/api/v1/captures` bridge. A version 4 database must contain that table and pass the foreign key check before the drop. Memories, revisions, tombstones, sessions and devices are untouched. Version 2, 3 and verified SP1 databases import directly into version 5 without creating the sidecar. Unknown versions, including 6 and above, fail without mutation.

Client queues reconcile on their side. A legacy row converts to the canonical payload described in the [client contract](client-contract.md). Rows created through the SP2.3 bridge already carry the canonical fingerprint and replay with `200`. A row imported from version 2 or 3 replays when it had no reviewed text. With reviewed text it returns `409 memory_id_conflict` and stays local for explicit recovery. Never import a DropI database. The canonical owner and phone representations include accepted revision data and authorized metadata. Capture-only callers get minimal receipts and generic conflicts. Internal digests and storage keys stay server-side. [Authentication contract](auth-contract.md)
