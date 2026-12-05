# Daymote SP6 handoff to SP7

**Suggested acceptance: PASS — DEFERRED QA.** The journal phase is complete in code and automated evidence:

- Original and Refined views with manual revisions (SP6.1);
- the bounded server-side AI editor (SP6.2);
- web AI review over the existing journal (SP6.3).

No external AI provider has been contacted or approved. Live provider, linguistic fidelity, consent wording and physical or installed-browser checks remain open gates. This handoff is not a release certificate.

## Repository state and provenance

The pre-step HEAD for SP6.3 is **0a977ac** (`SP6.2 - Implement bounded server side AI refinement and proposal lifecycle`) on Daymote's main branch at C:\lopix\daymote. The working tree was clean at entry. SP6.3 remains in the working tree with an empty index. The owner commits after review, and the next session verifies the real commit against this record.

| Commit | Phase outcome |
| --- | --- |
| 116f9ac | SP5.4 accepted baseline: responsive web workspace and capture |
| 38a0d42 | SP6.1 adds the Original Timeline and Refined Journal on one projection, manual revisions with expected versions, conflict recovery and restore |
| fd4c0f5 | SFIX.1 fixes real keyboard paste (MQA-01) and service-worker control after a hard reload (MQA-02) |
| 145fad5 | SFIX.1 closes Manual QA Checkpoint 3 after the owner's passing retest |
| 0a977ac | SP6.2 adds the owner-only refinement API, schema v8 `refinement_requests`, immutable `ai_proposal` revisions, acceptance through the shared revision path and a provisional, disabled-by-default DeepSeek adapter |
| SP6.3 working tree | Web Refine entry and Refine day review, a test-only provider harness, an Android accepted-revision live check, documentation and phase closure |

DropI stays read-only provenance. Daymote keeps separate origins, databases, credentials, pending data and signing identities. [SP5 handoff](SP5_HANDOFF.md) · [Foundation provenance](../foundation-import.md)

## Functional outcomes

- **Journal (SP6.1).** Both views share one day query, the same IDs and the same capture order. Original renders the immutable original text or transcript, the original note and authorized assets. Refined renders the accepted head (`current_revision`), falling back to the original. A manual save is a complete text-and-note snapshot with `expected_version`. A lost reply is reconciled by the fixed revision ID. Conflicts are explicit, never merged. [Journal contract](../journal-contract.md)
- **AI editor (SP6.2).** The provider edits one selected text. Its output is stored as a separate proposal. Only explicit owner acceptance changes Refined, through the same expected-version transaction as a manual save. Failures and risky output never change the journal. [AI contract](../ai-contract.md)
- **Review UI (SP6.3).** Refined Journal adds the secondary **Suggest edits with AI** entry action and the **Suggest edits for this day** panel. The dialog compares the source with the candidate and offers **Accept proposal**, **Keep current text**, **Edit proposal** and **Close**. Disabled, in-progress, ready, unchanged, failed, interrupted, busy, conflict, outdated, ambiguous and retry states are shown in plain English. [Journal contract, SP6.3 integration](../journal-contract.md#sp63-integration)

### Entry and day behavior

- **No implicit calls.** Nothing is sent on load, capture, date navigation, refresh or sync. Opening the dialog or panel reads only `GET /api/v1/ai/status`. A provider call requires an explicit Send, Try again, Check again, Request a new proposal or **Send N selected** click.
- **Disclosure.** Before the first send, the UI says that only the selected text goes to the configured provider and model, that notes, photos, videos and audio are not sent or analyzed, and that nothing changes without acceptance. Afterwards it shows a one-line reminder.
- **Identity.** One client request UUID per entry is bound to the displayed version and head, with `source: "current"`. A request already running is returned again, so repeated clicks send once.
  - An ambiguous reply (network, 5xx, 408 or the poll limit) keeps the UUID for a replay, which never re-bills.
  - `202 pending` is polled every 2 s, at most 90 times.
  - A result is applied only when the session generation, entry ID and request UUID still match.
- **Close is not cancel.** Closing the dialog leaves the server request running. The entry shows its status, and the result appears only on that entry.
- **Refine day.** It never sends the day as one narrative.
  - **Selection:** up to **8 explicitly selected** eligible entries per batch. Nothing is preselected, and late memories are never added.
  - **Skipped:** media-only and empty entries are counted and never sent. Entries over 12,000 code points are counted separately.
  - **Sending:** one request at a time through the entry operation, each as its own proposal with its own status and decision. Entries already waiting for a decision are not resent.
  - **Stopping:** **Stop after current entry** marks unscheduled entries Not sent. `refinement_busy` and `ai_disabled` replies stop the batch. Leaving the day or the view stops scheduling.
  - **Retry:** **Retry N not completed** re-sends failed, interrupted, busy and unsent entries.
  - **Empty days:** a day without text stays fully readable.

### Source-version and acceptance invariants

- **Never changed by AI:** original text, transcript, segments, note, timestamps, assets and bytes. Tests check this byte for byte after rejected, failed, risky and conflicting operations.
- **Proposals:** a proposal is never `current_revision`. It is acceptable only while the memory's `version` and head equal its `input_version` and `source_revision_id`. The UI offers Accept only in that case. Otherwise the server returns `409 revision_conflict` or `refinement_not_acceptable`.
- **Acceptance:** acceptance writes kind `accepted` with `owner_acceptance` provenance and the proposal's exact text and note, at `version + 1`. The client verifies that reply, and an ambiguous reply is reconciled by GET of the same revision ID.
- **Edits:** an edited proposal is saved as `manual` with `owner_manual` provenance, never as an acceptance. **Edit proposal** is disabled while another manual draft is open, so unsaved owner text is never replaced.
- **Labels:** web labels an `owner_acceptance` head **Accepted AI proposal**. Android keeps its existing **Accepted revision** label.

### Platform capability matrix

| Platform | Original and Refined reading | Manual revision | AI request and decisions |
| --- | --- | --- | --- |
| Web owner session | Yes | Yes, including saving an edited proposal | Yes: entry and day review, accept, keep, edit and close |
| Android phone | Yes. Existing queries show the accepted head through `displayText` and `currentNote`. The original stays separate. | Yes, text only | No. Out of V1 scope. `403` on every AI route. |
| Wear and capture-only devices | No | No | No. `403` on reads and AI routes. Permissions are unchanged. |

## Architecture, paths and symbols

- **Backend (SP6.2, unchanged in SP6.3).**
  - backend/ai_editor.py: `EDITOR_INSTRUCTION`, `PROMPT_VERSION = "daymote-editor-v1"`, `editor_messages`, `parse_candidate`, `risky`.
  - backend/ai_provider.py: `PROVIDERS`, `AiSettings`, `configuration_from_environment`, `ChatCompletionsProvider`, `build_refiner`.
  - backend/refinement_storage.py: `RefinementStore` with `begin`, `run`, `finish`, `accept` and `reject`; `request_view`.
  - backend/refinement_api.py: the routes. backend/memory_schema.py: `create_refinement_schema`. backend/auth.py: `Permission.REFINE`, held by the owner session only.
- **Web (SP6.3).**
  - web/src/refinements.ts: `refinementSource`, `eligibility`, `planDay`, `newAttempt`, `requestRefinement`, `readRefinement`, `acceptRefinement`, `rejectRefinement`, `outcomeMessage`, `requestProblem`, and the constants `MAX_SOURCE_CHARS = 12000`, `MAX_DAY_BATCH = 8` and `REFINE_TIMEOUT_MS = 155000`.
  - web/src/useRefinements.ts: `useRefinements`, which provides `start`, `accept`, `reject`, `dismiss`, `peek` and `loadStatus`, keyed by entry and request ID.
  - web/src/Refine.tsx: `ReviewDialog`, `RefineEntry`, `RefineDay`.
  - Integration: Workspace.tsx creates one store per session. Timeline.tsx `EntryDetail` renders `RefineEntry` in Refined and seeds `RevisionEditor` (`DraftSeed`, `onEditing`, `onSaved`). style.css adds the comparison, dialog and panel layout.
- **Test-only provider harness.** backend/tests/ai_harness.py wraps `backend.main:app`. It sets a real `ChatCompletionsProvider` whose HTTP transport is the in-process `ScriptedTransport`, with a synthetic key. Actions: `edit`, `unchanged`, `risky`, `invalid`, `status`, plus an optional `hold`.
  - It adds `/test-harness/ai/*` control routes outside `/api/v1`. They are reachable only on the loopback API port and are not proxied to the browser origin.
  - `backend.main` and `build_refiner` never import it, and unittest discovery does not load it.
- **Android.** No production change. android/core LiveLoopbackTest adds an accepted-revision read and a capture-only read denial. tools/kotlin_live_loopback.py now starts the harness module so the owner can accept one proposal over real HTTP.

## Contracts, configuration and safe run commands

- **References:** [Journal contract](../journal-contract.md) · [AI contract](../ai-contract.md) · [API](../api.md#ai-refinement-sp62) · [Client contract](../client-contract.md#refined-journal-ai-review-sp63) · [Auth](../auth-contract.md) · [Runtime](../runtime.md)
- **Provider state.**
  - AI is disabled unless `DAYMOTE_AI_PROVIDER` names an allowlisted provider and the model, key, timeout and endpoint values are valid. Only `deepseek` with its two fixed Chat Completions endpoints is allowlisted.
  - **No key is configured anywhere in this repository or environment, and no provider call has been made.** `.env.example` holds empty placeholders only.
  - `/api/v1/ai/status` reports `not_configured` by default.
- **Proxy:** when AI is enabled, give `POST /api/v1/memories/*/refinements` an upstream timeout of at least twice `DAYMOTE_AI_TIMEOUT_SECONDS` plus 10 s. The web client waits 155 s.

```powershell
# Repository root
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -q
Push-Location web
npm.cmd test
npm.cmd run build
npm.cmd run test:browser   # serves web/dist: build first
Pop-Location

$env:JAVA_HOME = "$PWD/android/build/sp41-tools/jdk-17.0.21.1+2"
$env:ANDROID_HOME = 'C:/Users/Berk/AppData/Local/Android/Sdk'
$env:ANDROID_USER_HOME = "$PWD/android/build/sp41-tools/android-user"
$env:GRADLE_USER_HOME = 'C:/Users/Berk/.gradle'
$g = 'C:/Users/Berk/.gradle/wrapper/dists/gradle-8.13-bin/5xuhj0ry160q40clulazy9h7d/gradle-8.13/bin/gradle.bat'
& $g -p android --offline --no-daemon :core:test --rerun :native:testDebugUnitTest --rerun :mobile:testDebugUnitTest --rerun :wear:testDebugUnitTest --rerun :mobile:assembleDebug :wear:assembleDebug :native:assembleDebugAndroidTest :mobile:assembleDebugAndroidTest
& .\.venv\Scripts\python.exe tools\kotlin_live_loopback.py $g -p android --offline --no-daemon :mobile:testDebugUnitTest --tests dev.lopix.daymote.mobile.MediaCaptureLiveTest --rerun :native:testDebugUnitTest --tests dev.lopix.daymote.nativecapture.MediaLiveLoopbackTest --rerun :core:test --tests dev.lopix.daymote.core.LiveLoopbackTest --rerun
```

## Executed verification (SP6.3)

Commands ran on Windows 11 with Python 3.12, Node 26.13.1, Chrome 158 headless (Playwright Core 1.62.1), JDK 17, Gradle 8.13 and Android SDK 35. All storage was temporary and all content synthetic.

| Command | Outcome |
| --- | --- |
| backend unittest discover | **116 tests OK** (no backend source change in SP6.3) |
| `npm.cmd test` | **24/24 pass**, including 4 new adapter tests |
| `npm.cmd run build` (tsc, Vite, worker) | Pass |
| `npm.cmd run test:browser` | **Exit 0, 34 PASS lines**: the 26 inherited suites plus 8 new SP6.3 AI phases. Final run after the last source change. |
| Gradle core/native/mobile/wear JVM tests and debug/androidTest assembles | **BUILD SUCCESSFUL**, exit 0. JUnit: core 18, native 14, mobile 52, wear 8 tests, 0 failures. Six skips are the live-only tests (core 4, native 1, mobile 1), which ran in the next row. Mobile and Wear debug APKs and the androidTest APKs were assembled. |
| Kotlin live loopback (`tools/kotlin_live_loopback.py`) | **Exit 0, 5 PASS lines.** The 4 LiveLoopbackTest tests ran with 0 skipped, including the new accepted-revision test. A real loopback HTTP API ran from the harness module. The owner accepted a proposal over HTTP. The Kotlin phone read kind `accepted` with `owner_acceptance`, `displayText` equal to the proposal, the unchanged original and its day. Capture-only `get` returned `403 insufficient_scope`. Phone and capture-only tokens got `403` on refine. The existing MediaCaptureLiveTest and MediaLiveLoopbackTest chains passed. |

**Real behavior exercised by the 8 browser phases.** The phases run against the real loopback API and SQLite through the harness, with the real adapter and parser.

- **Load and disclosure.** No AI traffic on load, date navigation or refresh, and no AI action in Original. The first-use disclosure appears, the dialog is modal, Escape restores focus to the trigger, and no provider call is made before Send.
- **Single call.** Three synchronous clicks send exactly one POST and one provider call.
- **Close is not cancel.** A held call is closed and its late result appears only on its own entry.
- **Outbound payload.** It equals `{"text": <exact original>}` with system and user roles, the allowlisted URL and the synthetic Authorization header.
- **Layout.** The comparison is side by side at 1440 px and stacked at 390 px. The dialog fits the viewport, there is no horizontal overflow and the controls are at least 44 px.
- **Keep current text.** The memory stays byte-identical.
- **Accept.** It writes kind `accepted` with `owner_acceptance` and the exact proposal at version 1. Original, note and timestamps are unchanged, and Original Timeline still shows the original.
- **Failures.** A provider 500 and a risky candidate leave the memory byte-identical. An explicit retry produces a proposal.
- **Conflict.** A concurrent phone revision makes Accept return 409. The phone's revision is kept and Accept is no longer offered.
- **Edit.** An open manual draft blocks Edit proposal and survives. Edit proposal then saves `manual`/`owner_manual` with the transcript unchanged, and the used proposal is cleared.
- **Disabled and failing provider.** Disabled shows a truthful state and Send is disabled. Web capture succeeds while AI is off. A photo upload and finalize succeed while a failing provider call is held.
- **Refine day.**
  - Selection: 2 media-only entries are skipped. An outdated proposal is labelled as no longer acceptable. A late text memory appears unselected and is never sent.
  - Sending: four selected entries go out sequentially, with exactly 3 calls while the third is held. Outcomes: unchanged, provider failure, proposal, and Not sent after Stop.
  - Retry and decisions: Retry sends exactly 2. One proposal is accepted separately, and the others stay undecided.
  - Payloads: no outbound request contains any note, media caption or filename.
- **Day switch.** A late reply after switching days never appears on the other day and is reconciled on its own entry.
- **Bytes, caches and tokens.** Media bytes and metadata are unchanged. Worker caches hold no `/api/` response and no proposal text. The phone reads the accepted revision. Phone and capture-only tokens get `403` on refine and status, and capture-only gets `403` on the read.

**Screenshots.** Generated and **inspected** in ignored web/build/sp6.3/: review-desktop.png, review-mobile.png, day-panel-desktop.png and day-panel-mobile.png. Inspection found two misleading day-row labels: a decided entry fell back to "Waiting to send", and an outdated proposal read as ready. Both were fixed, regression assertions were added, and the final screenshots were re-inspected.

**Failures and skips.**

- One early full browser run failed in the inherited SP5.3 desktop photo-retry step. Its button was replaced by a journal refresh before the click. The unchanged step passed in the following five full runs, so it is recorded as a timing flake to watch, not a defect. Two runs failed in the new phase because of test expectations (Python JSON spacing and a reused day selection). Closing an idle day panel now clears the selection, which also prevents accidental re-sends.
- A first Gradle attempt omitted `ANDROID_HOME` and `ANDROID_USER_HOME` and failed before compiling with "SDK location not found". It was rerun with the documented environment.
- Not run, by plan:
  - emulator instrumentation, because SP6.3 has no native production change;
  - Firefox and WebKit, because their binaries are unavailable;
  - any live provider, because no approval or key exists.

## Deferred QA and decisions

Inherited DQA-001–012 remain open. Manual QA Checkpoint 2 remains deferred to final QA after SP7.3, and Checkpoint 3 is closed. The AI gates:

- **DQA-013:** live synthetic provider smoke and linguistic fidelity.
- **DQA-014:** provider approval, data policy, owner enablement and review of the disclosure wording.
- **DQA-015 (new):** the review UI with screen readers, mobile and installed browsers, and real provider latency.

[Cumulative register](../DEFERRED_QA_REGISTER.md)

Decisions and limitations:

- `source: "current"` is always used, so the editor refines what Refined shows. A request from the original after a manual revision would need a new UI control.
- The day batch is capped at 8 and sends sequentially, matching the server's one-pending-call rule. It has no background continuation: leaving the day stops scheduling, but a request already sent completes.
- Proposal outcomes live in memory for the signed-in tab. After a reload, an unaccepted proposal is not listed again (its server record remains). The owner can request a new one.
- No client cancellation exists, because the server has none.
- Android has no AI actions, and Wear permissions are unchanged.
- The harness is test-only. Production has no fake or fallback refiner.

## SP7 entry conditions and release gates

Start SP7.1 after independent SP6.3 technical acceptance and the owner's commit. Verify that the commit's parent is 0a977ac and that its scope matches the inventory below. Read AGENTS.md, the register and this handoff, and carry forward every open gate.

- **SP7.1 integration:** run the cumulative backend, web unit, build, browser (including the harness AI phase) and Kotlin JVM and live loopback gates together on one disposable environment. Re-run the emulator instrumentation set from SP5 where safe. Treat any regression in capture, media, journal or AI review as blocking.
- **SP7.2 reliability and security:** review AI routes for authorization, CSRF and Origin, rate and size bounds, the pending lease and interruption, log redaction, `no-store`, worker cache exclusion, and the absence of the harness from production entry points.
- **Release gates, not satisfiable by automation alone:**
  - DQA-014 owner provider decision and consent;
  - DQA-013 live synthetic smoke and fidelity review, which needs an authorized non-production key and spending approval;
  - DQA-015 assistive-technology and installed-browser review;
  - DQA-001–012 physical and hosted checks;
  - release signing and restore (DQA-006, DQA-007).

  AI must remain disabled in any release until DQA-014 and DQA-013 pass.

## SP6.3 changed-file inventory

There are 12 modified and 7 new files, including this handoff. The index is empty.

| Scope | Files |
| --- | --- |
| Web application | web/src/Refine.tsx (new), refinements.ts (new), useRefinements.ts (new), RevisionEditor.tsx, Timeline.tsx, Workspace.tsx, style.css |
| Web tests | web/tests/refinements.test.mjs (new), refine-browser.mjs (new), browser.mjs |
| Backend test harness | backend/tests/ai_harness.py (new) |
| Android tests and tools | android/core/src/test/kotlin/dev/lopix/daymote/core/LiveLoopbackTest.kt, tools/kotlin_live_loopback.py |
| Documentation | docs/journal-contract.md, docs/ai-contract.md, docs/client-contract.md, docs/runtime.md, docs/DEFERRED_QA_REGISTER.md, docs/handoffs/SP6_HANDOFF.md (new) |
