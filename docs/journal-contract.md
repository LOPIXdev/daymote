# Daymote journal contract

SP6.1 gives each ready memory two views over its canonical record. The memory API, SQLite schema v7 and attachment delivery contract remain the source of truth. [Memory contract](memory-contract.md) · [API](api.md) · [Media contract](media-contract.md)

## Day projection

Original Timeline and Refined Journal use the same day query and the same memory UUIDs, UTC capture and receipt instants, and ordered original attachment metadata. The API assigns the day in its configured IANA journal zone and sorts by capture instant and UUID. Signed cursors keep the original bounds and ordering. A browser day read uses at most 20 pages of 100 records. A late-arriving capture that sorts before a cursor appears on refresh. Revision and upload times have no effect on day membership or order.

| View | Text | Note | Attachments |
| --- | --- | --- | --- |
| Original Timeline | Original typed text or the exact accepted transcript | Original note | Original ordered assets |
| Refined Journal without a head | Original text or transcript | Original note | Original ordered assets |
| Refined Journal with a head | Saved head text when present, otherwise original text or transcript | Head note as saved, including null | Original ordered assets |

Only the server's nullable current_revision is authoritative. It is paired with the accepted version and identifies an immutable manual or accepted row. An unaccepted proposal is absent from the head and the public revision reads. A media-only card can consist entirely of its attachments, provenance and capture time. Both views use the same private media components and original bytes.

Owner-scoped pending copies appear with their delivery state and original capture content. The matching web media job takes precedence over a server row until the client validates the finalization receipt. The API excludes pending and failed-upload memories from ready reads. Both projections retain the private media URL and shell-only cache policy.

## Edit and restore

- Open the entry to read its current accepted version and provenance. The web Refined editor submits text and note as a complete manual snapshot with a new UUID and the version captured when editing began. At least one field must be non-null. Empty UI fields become null. The API accepts up to 40,000 code points per field subject to the overall JSON body limit. Existing accepted rows and original fields stay immutable.
- The write transaction checks expected_version. A stale version or duplicate UUID returns 409 revision_conflict. A refresh may replace the saved view while leaving the editor's text, note and base untouched. Compare the saved entry and explicitly choose **Use latest version as base** before writing a draft against a newer version. Cancel discards the unsaved draft. Leaving the entry or session closes it. A connection or unconfirmed save leaves it open for retry in the active authorized entry.
- After an ambiguous write, the client reads the submitted revision UUID and verifies its kind, provenance, source, input and result versions and exact fields. Retrying the same base and payload reuses that UUID. Authorization denial locks private UI. A revision can have been saved successfully and already superseded by a newer one. The accepted view refreshes from the server after confirmation.
- **Original Timeline** is the reversible selection for every entry and keeps all accepted history. For an entry with original text or a note, web **Restore original** loads the exact source values into the editor. Saving creates a new manual revision with normal conflict checks. If the original has neither field, Original Timeline is the way to view its unadorned attachments. The manual API keeps its nonempty-snapshot invariant.
- Explicit memory deletion cascades into revision history and the original media cleanup. Reads and writes against a deleted UUID return the documented missing errors. Tombstones prevent stale saves from resurrecting a memory.

## Clients and authorization

| Client | Read | Edit |
| --- | --- | --- |
| Web owner | Original and Refined at the same Today, Archive or entry location. The selected mode lives in the journal hash, with Original as the default. | Text and note, Cancel, source restore draft, saved feedback, reload and explicit rebase. Unsaved drafts remain in memory for the open entry and session. |
| Android phone | Original and Refined in Today, past days and entry detail. Both read the same canonical attachment metadata. | Minimal display-text edit in Refined on text-bearing entries. The client's 10,000 code point edit limit remains. It carries the saved note forward. **Refresh entry** leaves the draft open so the owner can compare the new saved version and explicitly rebase. Web owns note editing and the restore-draft controls. |
| Wear and other capture-only devices | Capture receipts | Capture privileges only. Archive, revision, original-byte and deletion calls are denied. |

Web reads require the owner cookie and CSRF token. Browser writes also require the configured origin. The phone uses its scoped device token. Revision metadata and content are private and uncached. Session expiry or connection replacement clears private views and unsaved edits. The existing handoff documents the capture platforms and media transport. [Authentication](auth-contract.md) · [SP5 handoff](handoffs/SP5_HANDOFF.md)

## SP6.2 integration

The web projection is in web/src/day.ts and the editor in web/src/RevisionEditor.tsx. The revision API adapter is in web/src/records.ts. Android uses MemoryRecord.displayText and currentNote through JournalView. The server resolves the accepted head in backend/memory_storage.py and serves it through backend/memory_api.py. Keep proposal content separate from the accepted head until explicit acceptance against its source version. Preserve the Original renderer, day query and private attachment paths when adding proposal behavior. Tests may seed the established proposal and acceptance states through the storage object using synthetic data. SP6.1 runtime consists of the existing manual write path.
