<div align="center">
  <img src="web/src/diary/art/brandmark.webp" width="290" alt="DayMote brandmark" />
  <h1>Little moments. A whole life.</h1>
  <p><strong>Capture first. Organize later.</strong></p>
  <p>
    <a href="https://projects.lopix.dev/live/daymote-demo/"><img src="https://img.shields.io/badge/Experience_the_Live_Demo-B84463?style=for-the-badge" alt="Experience the live demo" /></a>
    <a href="https://projects.lopix.dev/daymote">
  <img src="https://img.shields.io/badge/PROJECT_PAGE-A18367?style=for-the-badge" alt="Project Page"/>
</a>
    <a href="https://github.com/LOPIXdev/daymote-demo"><img src="https://img.shields.io/badge/Demo_Repository-34313F?style=for-the-badge&logo=github&logoColor=white" alt="Demo repository" /></a>
  </p>
  <!-- When the project page is published, replace its badge with a link to the verified project page URL. -->
</div>

## Life doesn't wait for you to write it down.

Daymote is a private, cross-device multimedia journal built around a simple idea: **saving a memory should be as effortless as sending a snap to yourself.** A passing thought, a photograph, a few seconds of video or the sound of your own voice can become part of a personal diary without interrupting the moment itself.

Rather than asking you to remember an entire day in front of a blank page, Daymote lets you collect little pieces of life as they happen. Those pieces come together in a chronological archive, presented on the web as a living, handcrafted notebook you can return to years later.

The public demo opens a curated collection of my own memories from **2007–2026**, spanning **12 countries** and **450+ memories**. Explore the years, turn the pages, listen to my voice or add a few moments of your own. No account required; your additions stay in a temporary 60-minute browser session.

<p align="center">
  <a href="https://projects.lopix.dev/live/daymote-demo/"><img src="temp/fullscreen-closedbook.png" width="100%" alt="Daymote's leather diary, country stamps, year archive and capture controls" /></a>
  <br />
  <em>The Living Diary — click the notebook preview to explore it.</em>
</p>

## Why Daymote?

The name combines *day* and *mote* — a tiny particle. Not every memory needs to be a remarkable event; a collection of ordinary moments can tell a remarkable story.

The project grew out of the friction of traditional journaling: remembering what happened, finding the energy to start and deciding how to organize it. Its mission is to reduce those barriers, making journaling more approachable for different attention patterns, routines and ways of expressing oneself.

**Minimum effort, maximum expression.** Capture now, organize later, and revisit whenever you want. No daily streak to maintain, no category to choose before saving, and no AI required to record a memory. The long-term vision is a dependable personal life archive that grows with its owner.

## The experience

### Capture without breaking the moment

Write a thought, dictate a sentence, record audio or save a photograph or video. Review it, add an optional note and send it to your journal. The archive, rather than the capture flow, takes care of chronology.

<p align="center">
  <img src="temp/desktop-write.png" width="100%" alt="Desktop capture: a lined writing sheet beside a childhood memory in the diary" />
</p>

### A diary that feels like a diary

Leather covers, handwritten typography, folded archive tabs, Polaroids, playable cassettes and film strips form an interactive visual language. Deterministic pagination arranges mixed media into readable pages; contextual transitions and optional paper sounds and jazz give the demo a tactile rhythm without making sound a requirement.

<p align="center">
  <img src="temp/page-details-last.png" width="49%" alt="December 9, 2026: the creator's welcome note, voice recording and photograph" />
  <img src="temp/page-details.png" width="49%" alt="Czechia travel diary with city labels, handwritten notes, photographs and playable video" />
  <br />
  <em>Personal reflections on the left; a journey through Czechia on the right.</em>
</p>

Explore the demo by year, month and day, or select a country stamp to browse a geographic sequence of memories. City and country labels draw on available capture metadata and reconciled trip context. The archive combines real personal media with reconstructed English diary writing; not every entry was written on its original capture date.

### Across devices

| Platform | Purpose |
| :-- | :-- |
| **Web / PWA** | Capture, revisit, play media, edit revisions and review optional AI suggestions in the private product. |
| **Android** | Native text, dictation, photo, audio and video capture, local review, delivery and journal access. |
| **Wear OS** | A standalone, capture-only prototype for quick speech-to-text or typed memories, with review and queued delivery. |

<p align="center">
  <img src="temp/mobile-record.png" height="350" alt="Actual mobile browser recording audio with the Daymote cassette interface" />
  &nbsp;
  <img src="temp/wear-os.webp" height="350" alt="AI-assisted visualization of the Daymote voice capture interface on a physical smartwatch photograph" />
  <br />
  <em>Mobile web capture (actual demo) · Wear OS capture concept (AI-assisted UI visualization, not a device test screenshot).</em>
</p>

## Two builds. One product vision.

The public experience is deliberately separated from the private application. This repository contains the full engineering foundation; the companion demo makes the experience accessible without exposing the owner's private service.

| | Private Daymote — this repository | Public Daymote Demo |
| :-- | :-- | :-- |
| **Access** | Single owner, authenticated clients | Anyone, no account |
| **Storage** | Persistent SQLite archive and private media files | IndexedDB for temporary visitor data; bundled archive media |
| **Clients** | Web / PWA, Android and standalone Wear OS | Responsive browser experience |
| **AI** | Optional server-side editor, disabled by default | Clearly labeled curated simulation; no live AI calls |
| **Lifecycle** | Persistent personal workspace | 60-minute session, reset and expiry |
| **Delivery** | Self-hosted/local runtime; hosted release not yet validated | Static Cloudflare Pages, Git-based deployments |

Demo visitor data is not uploaded to the private backend. Refreshing does not extend the session; expired data is cleared when the application next runs if the browser was closed. The demo is not a permanent or sensitive-data archive.

## Architecture & engineering

```mermaid
flowchart TD
    subgraph Product[Private Daymote]
        W[Web / PWA] --> O[Client capture and durable outboxes]
        A[Android] --> O
        R[Wear OS - capture only] --> O
        O --> API[FastAPI - scoped API v1]
        API --> DB[(SQLite)]
        API --> M[Private original media]
        API -. Optional .-> AI[AI refinement adapter]
    end
    subgraph Demo[Independent public demo]
        CF[Cloudflare Pages] --> UI[React living diary]
        UI --> L[Local API adapter]
        L --> IDB[(IndexedDB)]
        UI --> S[Bundled archive media]
    end
```

| Engineering decision | What it protects or enables |
| :-- | :-- |
| **Immutable originals** | Original text and media remain intact across editing; accepted revisions and AI proposals are separate records. |
| **Durable capture & idempotency** | Stable memory IDs, persisted outboxes, retry and acknowledgement checks guard against lost connections and duplicate delivery. |
| **Time-aware chronology** | Capture time is distinct from server receipt time; UTC timestamps and configurable IANA journal zones support deterministic day grouping. |
| **Scoped access & private media** | Owner sessions, revocable device credentials, capture-only Wear permissions and authorized media retrieval. |
| **Deterministic notebook composition** | Pagination based on content and page geometry; responsive spreads and single-page mobile layouts. |
| **Independent demo data layer** | A browser-local adapter reuses the private API's response shapes. Atomic IndexedDB transactions and session fencing protect temporary state; bundled media loads on demand. |

### AI edits your words. It never writes your life.

The private product treats AI as an optional editor, not an author. Suggestions improve existing wording and readability without inventing events, feelings or relationships. Review and acceptance are explicit; the original is never overwritten. Capture and retrieval work without AI. The adapter is implemented, but live provider approval and validation remain open. The public demo uses curated simulated suggestions instead.

### Technology stack

| Layer | Technologies |
| :-- | :-- |
| Backend | Python 3.12 · FastAPI · SQLite · Uvicorn |
| Web | React · TypeScript · Vite · CSS animations · PWA APIs |
| Native | Kotlin · Jetpack Compose · Wear OS · WorkManager · OkHttp |
| Demo | IndexedDB · browser Media APIs · Cloudflare Pages / Workers routing |
| Verification | Python unittest · JVM tests · Android instrumentation · Playwright / Chromium |

## Development & verification

The project evolved through seven engineering phases: product isolation, memory and backend contracts, multimedia infrastructure, native and wearable clients, web capture, journal and AI refinement, and integration verification. The creative Living Diary redesign followed, then the standalone demo, historical archive, country navigation, soundscape and mobile refinement.

**Status:** private product RC0 (engineering complete, deferred release QA); public demo feature-frozen and available online. The private release record documents 131 backend tests, 24 web unit tests, 35 browser scenario pass lines, JVM and live loopback checks, Android emulator tests and debug APK builds. The demo has its own regression suites for session lifecycle, capture, archive, places, sound and mobile entry. These are reported development results, not a production certification.

Physical native-device acceptance, hosted TLS/restore, release signing and live AI validation remain open. Wear OS is a prototype, and the public demo is not a claim of App Store or Play Store availability.

## Getting started

**Just curious?** Open the [live demo](https://projects.lopix.dev/live/daymote-demo/) — no installation or credentials needed.

<details>
<summary><strong>Run the private product locally</strong></summary>

<br />

Prerequisites: Python 3.12, Node 22.12+ and the repository's pinned dependencies. From the repository root on Windows:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd --prefix web ci
```

Follow the [runtime guide](docs/runtime.md) and [environment template](.env.example) to configure private storage, a fresh owner secret and the exact web origin. For a disposable loopback development environment, use the documented HTTP-only test settings; never reuse them for production.

In separate configured terminals:

```powershell
.\.venv\Scripts\python.exe -m backend.run
npm.cmd --prefix web run dev
```

The documented local defaults are API port `18470` and Vite port `18471`. For production build and preview instructions, see the runtime guide.

</details>

<details>
<summary><strong>Build Android and Wear OS debug APKs</strong></summary>

<br />

With JDK 17 and Android SDK platform 35 configured, run from the repository root:

```powershell
.\android\gradlew.bat -p android :mobile:assembleDebug :wear:assembleDebug
```

The two APKs are generated independently under each module's `build/outputs/apk/debug/` directory. Install using Android Studio or ADB and provision each client with its own scoped credential against the authorized API endpoint ending in `/api/v1`. See the [native setup guide](docs/native-setup.md) for the precise procedure and debug-versus-release networking rules. No public APK distribution is implied.

</details>

### Documentation

| Topic | Reference |
| :-- | :-- |
| Runtime, deployment & native clients | [Runtime](docs/runtime.md) · [Native setup](docs/native-setup.md) |
| API, authentication & capture | [API](docs/api.md) · [Auth contract](docs/auth-contract.md) · [Client contract](docs/client-contract.md) |
| Data, media & AI | [Memory contract](docs/memory-contract.md) · [Media contract](docs/media-contract.md) · [AI contract](docs/ai-contract.md) |
| Creative development | [Living Diary](docs/ux1-living-diary.md) · [UX polish](docs/ux2-final-polish.md) |
| Release evidence & limitations | [RC0](docs/release-rc0.md) · [Integration](docs/integration-verification.md) · [Security](docs/security-baseline.md) · [Deferred QA](docs/DEFERRED_QA_REGISTER.md) |
| Foundation & development history | [Source provenance](docs/foundation-import.md) · [Phase handoffs](docs/handoffs/) |

---

<div align="center">
  <strong>Daymote — a LOPIX personal software project.</strong>
  <br />
  Designed and developed by <a href="https://github.com/LOPIXdev">LOPIXdev</a>.
  <br />
  <em>Preserve the moment. Protect the original.</em>
</div>
