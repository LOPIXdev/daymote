# Daymote journal contract

SP6.1 gives each ready memory two views over its canonical record. The memory API, SQLite schema v8 and attachment delivery contract remain the source of truth. [Memory contract](memory-contract.md) · [API](api.md) · [Media contract](media-contract.md)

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

## AI proposals (SP6.2)

SP6.2 adds server-side refinement. [AI contract](ai-contract.md)

- **Proposals.** A refinement stores its candidate as an immutable `ai_proposal` revision bound to the memory's accepted version and head. Proposals never appear in `current_revision`, day pages or revision reads. Both views stay as defined above until the owner accepts.
- **Source.** The editor receives either the original text or transcript, or the text the Refined Journal currently shows. It never receives a rejected or unaccepted proposal. Media-only entries have no source and are not sent.
- **Acceptance.** Acceptance uses the same expected-version transaction as a manual save and copies the proposal's exact text and note. A manual save, an acceptance or a deletion during the call discards the output. A proposal whose version or head has changed can no longer be accepted (`acceptable: false`, `409 revision_conflict`). Rejection keeps the accepted text. Deletion cascades requests and proposals.
- **Failures.** Provider errors, timeouts, throttling, invalid, empty, oversized or risky output, and interruption leave the original and accepted text unchanged.

## SP6.3 integration

The web projection is in web/src/day.ts and the editor in web/src/RevisionEditor.tsx. The revision API adapter is in web/src/records.ts. Android uses MemoryRecord.displayText and currentNote through JournalView. The server resolves the accepted head in backend/memory_storage.py and serves it through backend/memory_api.py. Refinement routes are in backend/refinement_api.py, the lifecycle in backend/refinement_storage.py, the provider adapter in backend/ai_provider.py and the editor instruction in backend/ai_editor.py.

SP6.3 adds the web review surface over those routes. It is a secondary action in Refined Journal. Reading, copying, manual editing and capture never depend on it, and Original Timeline has no AI action.

- **Code.** The adapter and validation are in web/src/refinements.ts, the per-entry request store in web/src/useRefinements.ts, and the dialog, entry action and day panel in web/src/Refine.tsx. Workspace.tsx creates one store per signed-in session and passes it to EntryDetail in Timeline.tsx and to the Refined day view. RevisionEditor.tsx accepts a proposal as a draft seed.
- **No implicit calls.** Nothing calls the AI routes on load, capture, date navigation, refresh or sync. Opening the dialog or day panel reads `GET /api/v1/ai/status`. A provider call needs an explicit **Send** click. The first-use notice says that only the selected text goes to the configured provider and that notes, photos, videos and audio are not sent or analyzed. Later uses show a one-line reminder. A local `daymote.aiNotice.v1` flag only shortens the notice. It is not consent and stores no content.
- **Request identity.** Each send creates a client request UUID bound to the displayed version and head, with `source: "current"`, so the request uses the text Refined Journal shows. A replay of a request already running for an entry returns the same promise, so repeated clicks send once. An ambiguous reply (network, 5xx, 408 or poll limit) keeps the UUID and offers **Check again**, which replays it. A `202 pending` replay is polled every 2 s for up to 90 reads while the session lasts. Every result is applied only when the session generation, entry ID and request UUID still match, so a late reply never reaches another entry or day.
- **States.** The dialog shows unavailable or disabled configuration, in progress (`aria-busy`, progress bar), proposal ready, unchanged, failed, interrupted, busy, conflict, outdated proposal, no text, too long and an ambiguous outcome, each in plain English. Failed and interrupted outcomes say that nothing changed. **Try again** is a new explicit request. **Close** never claims to cancel. The entry keeps a status line, and the result appears on that entry when it arrives.
- **Decisions.** The comparison shows the sent source text beside the proposal, side by side on wide screens and stacked below 720 px, with bounded scroll areas. **Accept proposal** posts a new revision UUID with the displayed version. It is offered only while the version and head still match. An ambiguous reply keeps that UUID for **Retry accept**. **Keep current text** rejects the proposal. **Edit proposal** closes the dialog and opens the manual editor with the proposal text and note. A notice says the save creates the owner's own manual revision, which uses `owner_manual` provenance. It is disabled while another manual draft is open, so unsaved owner text is never replaced. Escape and Close return focus to the trigger. Escape is ignored while a decision is being written.
- **Labels.** An accepted head with `owner_acceptance` provenance is labelled **Accepted AI proposal** in Refined Journal. Original Timeline is unchanged.
- **Refine day.** **Suggest edits for this day** opens a non-modal panel. Entries with text are listed for explicit selection, up to 8 at once. Nothing is preselected and a late memory is never added. Media-only and empty entries are counted as skipped and never sent. Text over 12,000 code points is counted separately. Selected entries are sent one at a time through the same entry operation, each with its own request, status and decision. Entries already waiting for a decision are not sent again. **Stop after current entry** marks unscheduled entries **Not sent**. **Retry N not completed** re-sends failed, interrupted, busy and unsent entries. A `refinement_busy` or `ai_disabled` reply stops the batch. Leaving the day or the Refined view stops scheduling. A request already sent finishes on the server and its result stays attached to its entry. Closing the panel clears an idle selection. A day without text stays fully readable.
- **Privacy.** Proposal text lives only in React memory for the signed-in session. API responses are `no-store` and the worker caches only the shell, so no proposal or source text enters a service worker cache.

### Platform capabilities

| Platform | Original and Refined reading | Manual revision | AI request and decisions |
| --- | --- | --- | --- |
| Web owner session | Yes, including Accepted AI proposal labels | Yes, including saving an edited proposal | Yes: Refine entry, Refine day, accept, keep, edit and close |
| Android phone | Yes, through the existing day and entry queries. `displayText` and `currentNote` show the accepted head, and the original stays separate. The label reads Accepted revision. | Yes (text only, existing limits) | No. Out of V1 scope. The phone token gets `403` on every AI route. |
| Wear and other capture-only devices | No | No | No. Capture-only tokens get `403` on reads and AI routes. Permissions are unchanged. |
