# Daymote client contract

SP2.4 moves the web, Android phone and standalone Wear clients onto the canonical [Memory API](api.md). This document describes what each client sends, when it may clear local state, and how pending rows written by earlier clients are migrated. The server rules are in the [storage contract](memory-contract.md) and the [authentication contract](auth-contract.md).

## Capture payloads

A draft receives its UUID and capture instant at the first keystroke or the first accepted speech round, using that round's start time. Both stay fixed across review and retry. Once queued, the same identity survives app restarts and credential replacement within the same scope. The phone's unsaved editor is held in memory for the current process. Clients send capture time as UTC with a `Z` suffix and at most six fractional digits. They leave `capture_offset_minutes` and `capture_zone` unset.

| Client | Text capture | Dictation |
| --- | --- | --- |
| Web (`Composer`) | `capture_method: "text"`, `source: "web"`, `original_text` | `dictation`, `web`, one exact accepted transcript segment entered via the device keyboard or typed as a fallback |
| Android phone (`CaptureEditor.payload`) | `text`, `android`, `original_text` | `dictation`, `android`, `transcript_segments` with every accepted recognition round in order |
| Wear (`WatchReview.payload`) | `text`, `wear`, `original_text` | `dictation`, `wear`, `transcript_segments` with the single accepted result |

The phone keeps the exact accepted segments joined by a newline as the original transcript and uses the same join for untouched review text. Continuation after a user edit appends to the edited text with a space where needed (SF.1). Cancelled, failed, empty, stale and over-limit recognition results leave the previously accepted draft intact. When the reviewed text differs from the original, the client adds `initial_review: {"text": ...}`. The server stores it as revision 1 and retains the original separately. The Kotlin shells cap dictation at 40 segments and a 10,000 code point original. All clients keep the inherited 10,000 code point limit for typed and reviewed text, below the server's 40,000.

The shared Kotlin models live in `android/core/src/main/kotlin/dev/lopix/daymote/core/Memory.kt` (`CaptureDraft.text`, `CaptureDraft.dictation`, `MemoryCreate`, `CaptureReceipt`, `MemoryRecord`, `RevisionRecord`, `MemoryPage`). Web types are in `web/src/memories.ts`.

## Acknowledgement before removal

A pending row is removed only after a `200` or `201` whose body acknowledges that exact payload.

- Capture-only devices (Wear, Shortcut) require a receipt with the same `id` and capture instant, and a parseable `received_at`.
- Owner browser and phone require the full record to match `id`, capture instant, `capture_method`, `source`, `original_text`, the joined `original_transcript`, `transcript_segments` and `original_note`, with `state: "ready"` and a version of at least 1 when an initial review was sent. A replay after a later edit is accepted, because the fingerprint check on the server already proved that the initial review matched.

The text and dictation implementations are `createMemory` in `web/src/records.ts` and `CaptureApi.create` and `MemoryRecord.acknowledges` in Kotlin. Redirects, unparseable bodies, mismatched records and timeouts leave the row pending. Attachment jobs require an exact finalization receipt. [Media API](api.md#media-transfer-sp32)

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

The phone opens Capture at launch and accepts only phone credentials in Connection. Once associated with a scope, a draft can be saved only into that scope. The user can restore the original connection to resume the draft or explicitly clear it. A successful local enqueue clears the draft and reports Pending. The last saved capture reports Synced only when the outbox reports its matching acknowledgement. Confirmed discard targets one pending copy in the active scope.

## Standalone Wear capture (SP4.4)

`MainActivity` delegates to the system recognition activity in the watch language. `WatchWorkspace` assigns the UUID and capture instant at input launch and accepts a single final result as the exact original transcript. Cancellation, no result and provider, microphone or network failure never enqueue. **Type instead** is available after an unsuccessful or canceled speech attempt. The watch can use its own keyboard when the remote input activity is unavailable. Display edits during review are optional and preserve the original. Review remains in memory until **Send** successfully commits the capture to the watch outbox.

The watch accepts capture-only credentials. A draft started on a configured watch stays with the original canonical API URL and owner. An unconfigured draft associates on its first send attempt. A failed enqueue leaves that draft open with its UUID, time and scope. Replacing the credential for the same URL and owner preserves the draft and queue. Changing either scope component hides the earlier rows and receipt. **Forget connection** removes the credentials and retains durable rows under their original scope.

| Wear feedback | Meaning |
| --- | --- |
| Saved on watch / Pending | SQLite accepted the payload. The item is waiting for delivery, including backoff after a transient error or invalid receipt. |
| Retry queued | WorkManager accepted replacement of the previous unique request. Android's connected-network constraint still applies. |
| Blocked | The row has a terminal rejection, or the whole scope is paused after enrollment or create authorization failed. After configuring a replacement token in the same scope, retry explicitly. |
| Latest receipt · Synced | A validated receipt removed one row and became the single stored acknowledgement for this scope. Other items can still be Pending or Blocked. |

The watch uses `Outbox`, `NativeRuntime`, `SqliteQueue` and `CaptureApi` for direct text delivery. Pending records and their originals are visible only in the selected scope. Confirmed discard targets one local UUID and cannot undo a create that already reached the server. The watch never invokes the archive or media paths. [Wear setup](native-setup.md#wear-capture-and-delivery)

## Reads and revisions

The web journal and the phone's Today pane read one journal day with `GET /api/v1/memories?day=YYYY-MM-DD&limit=100` and follow `next_cursor` for at most 20 pages. Pages must echo the requested day and keep one journal zone. Both clients use the server zone to compute Today and group local pending rows. The clients start with Europe/Istanbul and re-request Today if the server zone gives a different date. Card order is ascending capture instant and UUID, matching the API. The phone's pending row takes precedence over the same UUID until the local acknowledgement removes it. The phone Capture screen lists pending rows across days.

The phone retries an interrupted journal read once after 300 ms (SF.2). It labels previously loaded same-day results when a refresh fails. It clears loaded results and details on connection changes and on authorization denial from the journal or outbox. An outbox denial locks the day only when the text queue or a media job changes to an authorization failure while the current connection is active. A failure recorded under an earlier token stays visible and retryable on its queued item. After a token replacement the journal read decides current access. Journal snapshots stay in process memory.

The revision API accepts complete manual snapshots with `id`, `expected_version`, `text` and `note`. The web API helper carries the current note forward and uses the same revision ID on an identical retry supplied by a caller. After a network failure, unverifiable reply or `409 revision_conflict`, the helper reads `GET /memories/{id}/revisions/{revision_id}` to verify the submitted snapshot. The SP5.1 workspace has an Original view. Part 3 owns the Refined view and revision controls.

### Web workspace (SP5.1)

Today follows the server's journal date at midnight and on resume. Archive uses date selection and previous or next day links. Fragment links preserve browser history and keep the public shell entry point cacheable. Entry detail reads the authenticated UUID endpoint and distinguishes captured time from server receipt time. Outside a day view, the workspace can learn the zone from a single-item day probe. Refresh starts from the first page to include late arrivals. Replaced requests are cancelled and completed responses are applied only while their session is active.

The workspace retains one last-loaded day and one last-loaded detail in memory for the signed-in session. Offline and failed refreshes label any matching snapshot as stale. A reload starts with the public shell, the scoped local queue and the last zone verified for that session. The journal shows one card for a matching pending and server UUID until the create acknowledgement clears the local copy. An authorized record with a different payload keeps its own card and the rejected local copy remains recoverable in Settings.

Quick Capture accepts exact typed text and an optional exact original note, each limited to 10,000 code points. Send writes to IndexedDB before clearing the editor and displays Pending while the item is queued. Ctrl+Enter or Command+Enter works from the capture text fields outside IME composition. Unsaved drafts live in the active workspace session. The Original renderer displays preserved text, transcript and note. Copy original and Copy day keep exact source text, with a blank line between entries when copying a day. Attachments render authorized metadata with preview or playback marked for SP5.3 and no asset-content request.

Settings exposes retry and confirmed discard for scoped local copies. Discard waits for the current local delivery check to finish. Server deletion requires a separate confirmation in an authorized entry detail. Sign-out clears the archive, details and unsent drafts immediately and requests server revocation. If offline, the tab reports that server sign-out could not be confirmed. Session expiry or replacement clears the same in-memory state. Durable work stays under its original owner and origin.

### Universal web capture (SP5.2)

Capture offers Text, Dictation and Media. Dictation uses the browser text field as the input target for device keyboard dictation and offers typing in the same field. Accepting the draft sends one exact transcript segment. Daymote makes no Web Speech or transcription-provider calls. Keyboard dictation and its offline availability depend on the device.

Media accepts one photo, audio or video with an optional exact original note. Photo and video have separate camera-hint and ordinary file inputs. The browser decides whether a camera hint opens a camera or a picker. File capture time is stamped on selection and recording time on recorder start. Validation checks the first 64 bytes against the declared container allowlist and the existing 15, 25 and 80 MiB kind limits. A blank or generic MIME can be inferred from the bounded signature. Container validation does not establish codec playback or distinguish every audio and video track combination. The local preview uses an object URL which is released on leaving review, navigation or session lock. Preview failure leaves the original eligible for Send.

Direct audio recording requires a secure context, `getUserMedia`, `MediaRecorder` and an allowed supported audio MIME. The application opens the microphone only in response to Record audio. It stops at five minutes or once collected chunks reach 20 MiB, and rejects a recording if a trailing chunk would exceed the 25 MiB hard limit. Stop retains a valid review. Cancel or a recorder error releases tracks and discards the unfinished recording. Leaving Capture or visibility loss stops an active recording and retains a valid review when the browser can finish it. Selected files and reviews live in the active workspace's memory until Send completes.

Send atomically stages the immutable original Blob and manifest under the existing owner and origin scope. A failed stage retains the draft, note and original for retry. The media delivery panel displays actual uploaded bytes when the browser reports them and uses indeterminate progress otherwise. A matching queued job takes precedence over an already visible server record until validated finalization. The panel shows Synced only for a stored verified receipt. Explicit local discard leaves any server copy intact. Delivery resumes while the app is open and in the foreground. Browser quotas and eviction affect local pending originals.

### Desktop capture and private originals (SP5.3)

Capture's Media panel has a focusable paste and drop target. A pointer click leaves the browser caret in the target's text, so a real keyboard paste may target a non-editable child. The target accepts paste events from itself and those children only. A paste must contain one image file on its own. Empty paste, text mixed with files, unsupported types, folders and multiple files produce feedback. The ordinary file inputs accept the same media types and let the user choose the kind when a dropped file has ambiguous metadata. Text and edit fields retain their browser paste behavior. A pasted image with a missing or generic filename receives `screenshot` and the validated extension. Paste and drop use the same byte validation, review and explicit Send as the picker. The page never polls the clipboard.

Authorized ready cards display the original photo near the viewport and offer on-demand native audio and video controls. The viewport check unloads photo Blobs when they leave the loading margin. The entry detail offers an explicit original download. Photo and download requests carry the session cookie and CSRF token and verify the response type, declared length and actual length before creating a local Blob. The existing per-kind size limits cap the buffered bytes. A pending row stays in the queue state, even when a matching server record arrives before the finalization receipt.

Audio and video playback requires the production service worker to control the page. A hard reload (Ctrl+F5 or Shift+Reload) loads the document without the worker, and activation does not run again. Once the registration is ready, an uncontrolled window posts `daymote-claim` to the active worker, which calls `clients.claim()`. Players follow the resulting `controllerchange` without a reload. The claim changes control only; grants, ranges and caching are unchanged. If no worker becomes active, the fallback message and authorized download remain. Opening a player first rechecks the authenticated entry and its attachment metadata, including when the browser has buffered that URL before. The worker handles only same-origin native audio or video requests to the original-content route. For each request it asks the originating window to authorize the exact mounted asset. The window replies only for its active session generation. The worker sends the existing cookie and CSRF header to the API, forwards the browser's range unchanged, and streams the response directly. Grants are transient and no URL carries a credential. The worker does not cache media or private API responses. Navigation, player close and workspace lock remove the player source and release local object URLs. Entry detail's authenticated download remains available in a session if the service worker or native codec is unavailable.

### Responsive web workspace (SP5.4)

Today and Archive label the Original Timeline and keep the selected date visible. Keyboard users can skip the navigation to the page heading. Archive date controls keep their focus at the range boundaries. The confirmed delete flow first focuses Cancel, restores focus to the trigger on Escape or Cancel, and returns focus to the journal link for the viewed day after success. The owner sign-out dialog uses the same confirmation controls. Settings gives per-item delivery details. Capture and the journal show the active media upload and queued states, with determinate progress only when bytes are known. A terminal media rejection is Blocked, consistent with the phone's media delivery state.

Standalone install identity and shell-only caching continue to use the production manifest and versioned worker. With workers blocked, the online application still opens authenticated entry routes and offers an authorized original download. Streaming and offline reopening depend on an active service worker. [SP5 handoff](handoffs/SP5_HANDOFF.md)

### Refined Journal AI review (SP6.3)

The web Refined Journal adds an optional **Suggest edits with AI** entry action and a **Suggest edits for this day** panel over the owner-only refinement routes. A provider call follows only an explicit send. The client keeps one request UUID per entry until the outcome is known, replays it after an ambiguous reply and never applies a late result to another entry. Acceptance uses a new revision UUID against the displayed version. An edited proposal is saved through the manual revision path. Android shows accepted refined content through its existing reads and has no AI actions. Wear stays capture-only. [Journal contract](journal-contract.md#sp63-integration) · [AI contract](ai-contract.md#web-review-sp63)

## Legacy queue migration

Clients built before SP2.4 queued the inherited payload `{id, raw_text, text?, captured_at, source, input_type}`. The conversion is defined once in [`docs/contracts/legacy-queue-conversion.json`](contracts/legacy-queue-conversion.json), which the backend, web and Kotlin tests all load.

- `input_type: "text"` becomes `capture_method: "text"` with `original_text = raw_text`. `"voice"` becomes `dictation` with `original_transcript = raw_text` and no segments, because the old clients did not keep segment boundaries.
- `initial_review.text` is added only when `text` is present and differs from `raw_text`.
- `id`, `source` and the `captured_at` string are kept. No zone or offset is added.
- Anything else, including unknown keys, an unknown input type, a malformed UUID or a non-microsecond timestamp, is not converted.

Web: IndexedDB `daymote.pending` version 2 replaces the `creates` store with `memories` (key `[owner, memory.id]`) and `quarantine`. The upgrade runs inside the versionchange transaction, so it either converts every row or leaves version 1 intact. Owner keys and blocked reasons are kept. Unconvertible rows are copied verbatim into `quarantine` and never sent. Settings shows them for the signed-in owner with "Copy saved data" and a confirmed "Remove unreadable copy".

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

## Durable media transfer

### Android instant photo and audio (SP4.2)

Capture offers Photo and Audio alongside Text and Dictation. The phone delegates full-size photo capture to the system camera activity. A nonexported FileProvider grants temporary read and write access to one app-private photo URI. The provider exposes the photo output directory. Draft metadata and recordings use private paths outside that mapping. The app requests microphone permission for foreground audio and uses the existing system camera grant without requesting direct camera or broad storage permissions.

`MediaCapture` owns one pre-enqueue review slot. It persists the memory UUID, asset UUID, capture instant, owner/destination scope and review phase in `filesDir/instant-capture`. Photo time comes from launching capture. Audio time comes from starting the recorder after permission. System camera results carry the pending capture ID across activity recreation. The activity keeps the standard launch mode, so the launcher returns to an open camera task instead of clearing it. The app recovers a finished review after process recreation, also when the saved connection cannot be read. It revalidates an interrupted recording before showing review. Audio stops when the app leaves Capture or goes to the background, including rotation. Dictation and recording cannot run together. The elapsed-time indicator uses a monotonic clock started when the recorder starts and shows the five-minute limit. A recorder that fails to start is released and its empty file removed. Capture refuses to start below 32 MiB free and keeps no file or identity. Empty, corrupt, oversized and unsupported outputs never enter the outbox.

Photo keeps the JPEG, PNG or WebP bytes returned by the camera. The preview decodes a bounded image. Audio records mono AAC in MP4 with a five-minute or 20 MiB recorder stop limit and validates the completed container and track. Phone capture checks 32 MiB free before allocating a review file. The effective original maxima are 15 MiB for photos and 25 MiB for audio. The review can play the original recording. A photo uses `media_import` and audio uses `audio_recording` with `original_audio_asset_id`. Optional text goes to `original_note`. Audio capture has no transcript.

Send freezes the note and the existing identity for exact retry. The phone retains its review file after local staging failures and releases it after the shared outbox commits its private copy and job. If the app stops between that commit and the release, the recovered review is released once the snapshot shows its job or its own acknowledgement. Retry Send after an unobserved commit reuses the same memory and asset UUIDs. The shared queue adds no second job for the same manifest, and the API answers a resend of a finalized memory as an identical replay. A replacement token for the same scope retains the draft and queued work. A different scope locks the review and selects a different queue. The UI displays progress, paused/blocked states, retry and confirmed discard from the shared media snapshot. A confirmed discard removes only the queued local original. Daymote's server-side deletion flow governs remote cleanup.

### Android video, file import and media entries (SP4.3)

Photo, Video and Audio each offer a capture action and a Choose action. Record video delegates to the system camera through `ACTION_VIDEO_CAPTURE` with one app-owned FileProvider URI under `instant-capture/videos`. The intent asks for about 60 seconds and at most 80 MiB, but camera apps may ignore both hints. After capture the phone enforces the actual 80 MiB limit and requires an MP4 or WebM container with a readable video track. It never transcodes.

Choose uses the system Photo Picker for photos and videos and the document picker for audio. The Photo Picker library falls back to the document picker on devices without it. No storage or media permission is requested. While the result grant is valid, the phone copies the original once into `instant-capture/imports`, which the FileProvider does not expose. The copy streams in 64 KiB buffers and stops one buffer past the kind limit, even when the provider reports no size. A larger declared size rejects the file before opening it, and a declared size also needs that space plus 32 MiB free. The provider's file is only read. Its filename and metadata are never used. Display names are generated, and the capture time is the Choose action. Cancel import stops the copy and removes the partial file. A copy interrupted by process death is discarded with a message to choose the file again. Imports and camera videos use `media_import`. Only the phone recorder creates `audio_recording`, so imported audio never sets `original_audio_asset_id`.

Validation first applies the server's 64-byte signature table, then platform checks. `ImageDecoder` must decode a photo. Audio needs an audio track and no video track. Video needs a video track. HEIC/HEIF, QuickTime and Matroska are rejected with a message that names the supported formats. Codec playability on other devices is not proven (DQA-008).

Today lists server attachments by kind. A media job still on this phone appears as a "Saved on this phone" row with its transfer state and no preview. A server copy with the same ID stays hidden until the local acknowledgement, matching pending text. Entry details read server originals only through the authorized API. Photos up to 15 MiB use one bounded range request and are decoded with downsampling in memory. Audio and video play through `MediaPlayer` with a `MediaDataSource` that issues range requests in 256 KiB blocks and keeps at most four blocks (1 MiB) in memory. Nothing is written to disk or a shared cache. Redirects are refused, the bearer value travels only in the `Authorization` header, and each reply must match the requested `Content-Range` and the record's MIME type. A range read retries once after a dropped connection, for example an idle pooled connection the network closed. HTTP and protocol errors are not retried. Playback starts only on Play. The player is released when playback stops, on navigation and when the app stops. Readers created for a replaced connection stop sending requests. An access denial on a photo read locks the day.

Delete entry asks for confirmation, then sends `DELETE /api/v1/memories/{id}` with the phone's delete grant. The entry leaves the day only after `204`. A network failure keeps the entry and reports the deletion as unconfirmed. A retry is safe because a repeat delete also returns `204`. `401` or `403` locks the day. The server tombstone and original cleanup are unchanged. SP4.3 does not add an Android share target.

### Shared transfer and retention

Supply the stable memory UUID and capture instant and a stable UUID per original. Reuse them for the life of the draft. The library hashes the original and persists the complete manifest before local acceptance. New attachment jobs support up to eight originals and 160 MiB per memory. Each original is limited to 15 MiB for images, 25 MiB for audio and 80 MiB for video. Each installation's attachment queue is capped at 16 jobs and 320 MiB across locally stored scopes. The MIME allowlist follows the [media contract](media-contract.md).

| State | Meaning |
| --- | --- |
| Pending | Original and metadata committed locally. Delivery can start or resume. |
| Uploading | A delivery attempt is active. An asset reports bytes passed to the transport when available. A null value indicates indeterminate progress. |
| Uploaded (asset only) | A digest-qualified response verified that the server accepted this asset. The local original stays available. |
| Retryable | Connection loss, timeout, missing or mismatched receipt, concurrent upload, rate limit or transient server error. A full-file retry uses the same manifest and IDs. |
| Blocked | Definitive rejection or a missing or invalid local original. The local job stays available for review or explicit discard. |
| Auth paused | Requests stop for the affected credential generation after an auth or scope rejection. A verified replacement in the same scope or explicit retry can resume delivery. |
| Cancelled | Delivery is paused by request. The local originals stay available until an item-specific retry or discard. |
| Synced | The job's finalization was verified and its local acknowledgement was committed. The snapshot retains the most recent synced item for that scope. |

Every attempt replays the declaration, validates its identity and manifest and uploads only outstanding originals. A ready reader declaration response without digests can skip the uploads and must still pass finalize. Upload receipts must confirm both IDs, size and digest. Finalization must match the memory ID, exact capture instant, a valid receipt timestamp, and all asset IDs, sizes, digests and ready states. Any interruption before committing that acknowledgement leaves a recoverable job. Explicit discard releases only the local copy. An already accepted server upload can finish after cancellation or discard.

**Web.** Use `MediaTransfer` in `web/src/mediaTransfer.ts` with the active `Session`. Call `stage(draft, inputs)` with immutable Blobs and `start()` from the foreground workspace lifecycle. Use `snapshot()` and `subscribe()` for state and progress, and `retry(id?)`, `cancel(id)` and `discard(id)` for controls. `mediaStore.ts` adds IndexedDB v3 job, Blob and acknowledgement stores. It commits metadata and bytes in one strict-durability transaction, and removes both atomically with the final acknowledgement. Web Locks serialize staging and transfer across tabs on the origin. Staging requires a secure context with IndexedDB, SubtleCrypto and Web Locks. Web Crypto hashes one full file at a time, up to 80 MiB. Upload uses same-origin XHR with CSRF and real upload events. The app's CSP limits connections to its own origin, and the API serves its content endpoints directly. Retry runs while the page is visible and online and resumes on open, focus, visibility or reconnect. Closing the browser pauses delivery. Site-data clearing, eviction, storage denial and private browsing can remove or prevent staging. A successful transaction does not guarantee indefinite retention. Private bytes stay in IndexedDB and outside the service-worker shell cache.

**Android.** Use `MediaOutbox` in `android/native` with `NativeRuntime` and the configured `DeviceConnection`. Call `enqueueMedia(connection, draft, inputs)` with an opener for each file or stream. After it returns the source reference may be released. Use `observeMedia`, `retryMedia`, `cancelMedia` and `discardMedia` for controls. SQLite v3 keeps media metadata separate from the existing text rows. Originals are copied, hashed and synced under app-private, non-backup storage before the queue commit. Files are released only after committing finalization or explicit local discard. Recovery removes unreferenced staging directories and retains queued originals following process death. WorkManager uses a connected-network media lane separate from text and preserves SF.3 unique-work replacement for manual retry. Foreground resume and retry can use a same-owner same-destination replacement credential. OkHttp streams in 64 KiB blocks and cancels in-flight calls when the worker stops or the active credential changes. OS scheduling, process lifetime and app-data removal affect delivery and retention.

Both platforms set upload timeouts of two minutes for images, four for audio and ten for video, with a one-minute finalization timeout. V1 retries the bounded complete file. Camera, recorder, gallery, clipboard and playback UI are Part 2 work.
