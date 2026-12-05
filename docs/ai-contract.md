# Daymote AI editor contract

SP6.2 adds one bounded, server-side text refinement subsystem. The provider is an editor, not a journal author. A refinement produces a separate proposal. Only an explicit owner acceptance changes the Refined Journal, through the existing revision contract. Original memories, transcripts, notes, timestamps and media never change. SP6.3 owns the web review UI. [Journal contract](journal-contract.md) · [Memory API](api.md#ai-refinement-sp62) · [Memory contract](memory-contract.md)

## Provider selection

No provider has been approved. The [mission document](../plan/mission/DAYMOTE_MASTER_V2.md) names low-cost candidates such as Gemini or DeepSeek. It defers the decision to editing fidelity, latency, cost, data-use policy and journal privacy. SP6.2 therefore implements one **provisional** adapter:

- **Adapter:** `ChatCompletionsProvider` in `backend/ai_provider.py`. It uses the OpenAI-compatible Chat Completions wire format with `response_format: {"type": "json_object"}`.
- **Provider:** `deepseek`, one of the named candidates. Its Chat Completions API is a documented, stable HTTP interface with a JSON output mode. The adapter needs only the pinned `httpx2` client already in `backend/requirements.txt`. No dependency was added.
- **Endpoints:** fixed in code: `https://api.deepseek.com/chat/completions` (default) and `https://api.deepseek.com/v1/chat/completions`. Adding a provider or endpoint is a reviewed code change, never runtime input.

This selection does not make the provider approved for private journal content. See [Gates before real use](#gates-before-real-use).

## Configuration

Values belong only in the API process environment. The [environment template](../.env.example) lists names with empty placeholders. No `VITE_` variable exists, and no AI configuration reaches web or native clients.

| Variable | Rule | Missing |
| --- | --- | --- |
| `DAYMOTE_AI_PROVIDER` | Exactly `deepseek` | Refinement disabled (`not_configured`) |
| `DAYMOTE_AI_MODEL` | 1–64 characters of `A–Z a–z 0–9 . _ : -`, starting with a letter or digit. No default | Disabled (`invalid_configuration`) |
| `DAYMOTE_AI_API_KEY` | 16–256 printable ASCII characters without spaces. Secret | Disabled (`invalid_configuration`) |
| `DAYMOTE_AI_TIMEOUT_SECONDS` | Integer 5–120 | Defaults to 30 |
| `DAYMOTE_AI_ENDPOINT` | One of the provider's allowlisted HTTPS endpoints exactly | Provider default |

- **Disabled is the default.** Missing or invalid configuration never prevents startup, capture, upload, journal reads, manual revisions or playback.
- **Invalid values are logged by name only.** Startup logs `Daymote AI refinement is disabled: <VARIABLE> is invalid.` and never the value.
- **Status:** `GET /api/v1/ai/status` reports `enabled`, `reason`, `provider`, `model` and `prompt_version`. It never reports the key or endpoint.
- **No fake in production.** Production construction (`build_refiner`) returns the real adapter or nothing. There is no fallback or simulated success. Tests inject a fake through `app.state.refiner` only.
- **SSRF and transport.** The endpoint cannot be supplied by a client or set to an arbitrary URL. The adapter does not follow redirects, ignores proxy and netrc environment settings (`trust_env=False`) and sends the key only in the `Authorization` header.

## Data sent

Each call sends exactly one selected text, at most 12,000 code points:

```json
{"model": "<DAYMOTE_AI_MODEL>", "response_format": {"type": "json_object"}, "temperature": 0,
 "max_tokens": "min(8192, 512 + source length)", "stream": false,
 "messages": [{"role": "system", "content": "<editor instruction>"},
              {"role": "user", "content": "{\"text\": \"<selected text>\"}"}]}
```

The request never includes the memory or owner ID, note, capture or receipt times, time zone, device, location, attachment metadata, media bytes, audio, other entries, account data or tools. The memory text sits inside a JSON data field and is treated as untrusted material, not instructions. A test checks the outbound body for each of these exclusions against a loopback provider.

## Editor instruction

`PROMPT_VERSION = "daymote-editor-v1"` (`backend/ai_editor.py`). The golden fixture `backend/tests/fixtures/sp62/editor_request.json` pins the instruction's SHA-256 and the exact serialized request. Changing the instruction requires a new prompt version and fixture.

The instruction allows only spelling, punctuation, capitalization, spacing, paragraphing and obvious disfluency removal, and only when the meaning is unchanged. It requires the model to keep:

- language and mixed language word by word, with no translation;
- grammatical person, tense, chronology and named entities;
- numbers, dates, amounts and units;
- uncertainty, negation and questions;
- tone and sensitive or crude wording.

It forbids invented events, motives, feelings, dialogue, context, explanations, advice, summaries, headings, titles, date labels, captions, lists and formatting. It forbids removing content. Instruction-like text in the entry is to be edited, not obeyed. When no change is clearly safe, the model returns the text unchanged.

**Response schema.** Exactly `{"candidate": "<full edited entry>"}`. The parser rejects:

- duplicate or extra keys, and non-object or non-string results;
- invalid Unicode and control characters;
- prose around the JSON;
- a blank candidate;
- a candidate above `min(40,000, max(2 × source, source + 2,000))` characters.

A candidate equal to the source, ignoring outer whitespace, records `unchanged`.

**Risk checks.** These are conservative and reject; they do not flag. They prove nothing about meaning:

- **Digits:** the multiset of digit runs must match. This catches changed or added numbers.
- **Negation words:** the count of English and Turkish negation words must match, for example `not`, `never`, `n't`, `değil`, `yok`, `hiç`, `asla`. Turkish negation carried by verb suffixes such as `-me`/`-ma` is not detected.
- **Structure:** no new headings, bullets or code fences.
- **Length:** for changes larger than 40 characters, the trimmed length must stay within 0.6–1.5× the source.
- **Word overlap:** with five or more distinct words, at least half the source words must remain and at least half the candidate words must come from the source, compared without case or diacritics. This catches translations and rewrites.

A model can still change meaning while passing every check, for example by dropping hedging. **Owner review before acceptance remains mandatory.**

## Source selection

`source` is `original` (default) or `current`:

- **`original`:** the immutable original text, or the original transcript for dictation.
- **`current`:** the text the Refined Journal currently shows: the accepted head's text when present, otherwise the original text.

A rejected or unaccepted proposal is never a source. Every request binds to the memory's accepted `version` and head revision ID. The proposal carries the current head note (or the original note when there is no head) unchanged, so acceptance changes only the display text. A memory without a text source, such as a media-only entry, returns `422 not_refinable` and is never sent.

## Lifecycle

`POST /api/v1/memories/{id}/refinements` with a client-generated request UUID and `expected_version` runs one bounded synchronous call. The checks happen in this order, all before any outbound call:

1. Authorization, CSRF and Origin.
2. Request-ID replay.
3. Configuration.
4. Ready-memory ownership.
5. Version.
6. Source eligibility and size.
7. The single-call policy.

A pending row is committed before the call. A second transaction then records the outcome only if the memory still exists and its version and head are unchanged.

| State | Meaning | Acceptable |
| --- | --- | --- |
| `pending` | The call is running. A replay returns `202`. | No |
| `proposed` | A validated candidate is stored as an immutable `ai_proposal` revision. | Only while the memory's version and head match its source |
| `unchanged` | The provider returned the source unchanged. No proposal is stored. | No |
| `failed` | Terminal, with a failure code below. No proposal is stored. | No |
| `rejected` | The owner rejected the proposal. It is kept as history and never used as a source. | No |
| `accepted` | The owner accepted it. `accepted_revision_id` names the new accepted revision. | Already accepted |
| `interrupted` | The process stopped during the call, or its lease expired. The outcome is unknown. | No |

| Failure | Cause | Provider outcome | Retry |
| --- | --- | --- | --- |
| `provider_unavailable` | Connect error, connect or pool timeout, or HTTP 5xx | Not delivered, or failed server-side | A new request ID |
| `provider_throttled` | HTTP 429 | Refused | Later, with a new request ID |
| `provider_timeout` | Read or write timeout, overall deadline, or a dropped connection after sending | **Unknown, possibly billed** | Explicit owner decision with a new request ID |
| `provider_rejected` | Any other non-200 status, a redirect or `content_filter` | Refused | Fix configuration or input |
| `invalid_output`, `empty_output`, `oversized_output`, `risky_output` | Envelope or candidate failed validation, or `finish_reason: length` | Completed and billed | A new request ID only if the owner wants another attempt |
| `source_changed` | A manual edit, acceptance or other version change happened during the call | Completed. The output is discarded | Refine the new version |
| `internal_error` | An adapter defect. Only the exception type is logged | Unknown | Investigate |

- **No automatic retries.** The server never retries a provider call. Replaying the same request ID returns the stored row and never calls the provider again. That replay, or `GET /api/v1/memories/{id}/refinements/{request_id}`, is the reconciliation path after a lost reply or a closed client. Reusing an ID with a different memory, version or source returns `409 refinement_id_conflict`.
- **No cancellation.** The synchronous call runs to its deadline even if the client disconnects. Closing a UI must not claim cancellation. The stored result reconciles by request ID.
- **Concurrency.** A partial unique index allows at most one `pending` request per owner. A concurrent request returns `409 refinement_busy` without a call. A pending row older than the timeout plus 30 seconds becomes `interrupted` before a new request. At startup every `pending` row becomes `interrupted`, because no call can still be running.
- **Deletion.** Deleting a memory cascades its requests and proposals. A call that finishes after deletion returns `404 memory_not_found` and stores nothing. The tombstone blocks resurrection.
- **Bounds.**
  - **Calls:** one per owner at a time.
  - **Source:** 12,000 code points.
  - **Output:** `max_tokens` of at most 8,192 and a 512 KiB response body.
  - **Time:** configurable from 5 to 120 seconds. Connect waits at most `min(10, timeout)`, and each read or write waits at most the timeout. The overall deadline is checked between received chunks, so one call can last up to about twice the configured time in the worst case.

## Decisions

- `POST .../refinements/{request_id}/accept` with a new `revision_id` and the current `expected_version` writes an `accepted` revision through the same `insert_revision` path as manual edits. It copies the proposal's exact text and note with `owner_acceptance` provenance, and it checks the proposal's source version and head.
  - The request becomes `accepted` in the same transaction.
  - A replay with the same `revision_id` returns `200` with the same revision.
  - A stale version returns `409 revision_conflict`.
  - Any state other than `proposed` returns `409 refinement_not_acceptable`.
- `POST .../reject`, with an empty body, moves `proposed` to `rejected` and is idempotent. The accepted text is unchanged.
- Editing a proposal before saving is an owner-authored manual revision with `owner_manual` provenance. The SP6.3 web UI offers it as **Edit proposal**, which seeds the manual editor and never posts to `accept`.
- Provider success never changes the journal.

## Web review (SP6.3)

The web review UI is described in the [journal contract](journal-contract.md#sp63-integration). Its privacy rules:

- **Disclosure.** Before the first send, the dialog and day panel state that only the selected text goes to the configured provider (shown as provider and model from `/ai/status`), that notes, photos, videos and audio are not sent or analyzed, and that nothing changes without acceptance.
- **Explicit action.** Every provider call follows an explicit **Send**, **Try again**, **Check again**, **Request a new proposal** or day-batch **Send N selected** click. Load, capture, date navigation, refresh and sync make no AI request.
- **Replay and duplicates.** The client keeps one request UUID until its outcome is known. Repeated clicks send once.
- **Day batch.** A day batch sends at most 8 explicitly selected entries, one request at a time, each as its own proposal. It never sends the day as one narrative.

## Storage and provenance

Schema version 8 adds `refinement_requests` (`backend/memory_schema.py`). It stores:

- owner, memory and request IDs, and a binding hash;
- source kind, input version and source revision ID;
- provider, configured model and prompt version;
- state, failure code, proposal and accepted revision IDs;
- start, finish and decision times;
- latency, and input and output token counts when the provider reports them.

Identity columns are immutable by trigger. Candidate text exists only in the immutable `ai_proposal` revision row. The request row holds no source or candidate text. The database never stores the key, provider request IDs, response bodies or provider error messages. Logs contain request IDs, failure codes and counts only.

## Permissions

The new `refine` grant belongs only to the owner browser session. It covers status, refine, request reads, accept and reject. Phone and capture-only credentials receive `403 insufficient_scope` on every AI route, so native AI parity is excluded in V1. Session, CSRF and Origin checks follow the [authentication contract](auth-contract.md).

## Verification boundary

SP6.2 automated evidence:

- editor and parser fixtures;
- the real adapter against a local loopback HTTP server, covering serialization, parsing, status mapping, redirects, timeouts, dropped connections, unreachable endpoints, oversized and malformed envelopes, and key redaction;
- API lifecycle tests on real temporary SQLite with an injected fake refiner.

SP6.3 adds:

- web unit tests for the adapter's validation, eligibility, replay and acceptance reconciliation;
- a headless Chromium browser phase against `backend.tests.ai_harness:app`. This test-only ASGI entry wraps the production app and replaces only the HTTP transport of the real `ChatCompletionsProvider` with a scripted in-process responder. Production `build_refiner` and `backend.main` never import it.
- the Kotlin live loopback, which uses the same harness to accept a proposal over real HTTP before the Kotlin phone reads it.

None of this proves live provider behavior, provider-side JSON-mode compliance, or linguistic fidelity in Turkish, English or mixed text. **No outbound provider call was made.** No authorized non-production credential is configured.

## Gates before real use

Open each gate in order. They are tracked in the [deferred QA register](DEFERRED_QA_REGISTER.md) as DQA-013 and DQA-014.

1. **Provider decision and data-policy review (DQA-014).** The owner approves the provider and model. Review the provider's current terms for API data retention, training use, human review, data residency, subprocessors and deletion. An API key alone does not establish privacy. Record the outcome.
2. **Consent.** Before any real personal content is sent, the owner explicitly enables the provider for their own journal by configuring it on the server. The SP6.3 UI states that the selected text goes to the configured provider only when requested, and nothing is sent on page load, capture, navigation or sync. Automated tests confirm this. The owner's review of the wording on the final build remains part of DQA-014.
3. **Live synthetic smoke (DQA-013).** With an authorized non-production key and spending approval, send a few synthetic entries only. Cover Turkish, English, mixed language, numbers, negation, uncertainty and instruction-like text. Confirm JSON-mode compliance, error mapping and timing.
4. **Linguistic fidelity review (DQA-013).** The owner reviews the synthetic outputs for meaning preservation. They decide whether `daymote-editor-v1` and the risk checks are acceptable or need a new prompt version.
