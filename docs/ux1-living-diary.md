# UX.1 · The Living Diary

UX.2 later refined this interface; see [UX.2](ux2-final-polish.md) for the current sign-in, bookmarks, archive drawer and phone layout.

UX.1 replaces the web client's presentation with one handcrafted interface: a warm stationery desk with a leather notebook, a month-folder archive on the left edge and a capture tray along the bottom. It changes no backend route, schema, authentication rule, sync path, media transfer or AI behavior. Only `web/` changed. Android and Wear are untouched.

## What the owner sees

| Surface | Behavior |
| --- | --- |
| Sign-in | The cover of a private diary with a luggage tag. The form, labels, error and `Sign in` control are unchanged. |
| Home | The closed, personalized cover (greeting and date in the journal zone). Three handwritten links, **About**, **How to use** and **Sample diary**, sit on the cover. Clicking the cover opens today. **Close diary** returns to the cover. |
| Intro | Three notebook sections with the same renderer as the journal. The sample diary is labelled as made up, uses real `<audio>` and `<video>` elements on synthetic media in `web/public/diary/sample/`, and never writes to the journal. |
| Journal | Today, any day (`#archive/YYYY-MM-DD`) and entry detail, in **Original Timeline** (default) or **Refined Journal** (right-edge ribbons). Revision history, manual revision and explicit AI acceptance are unchanged. |
| Archive | Month folders grouped by year, lazy per month, from the existing `from_day`/`to_day` range query. Hover lifts a folder, today and the selected day are marked, and a date field reaches any older or empty day. On narrow screens it is a drawer. |
| Capture | Write, Record, Photo and Video from the tray. The notebook retreats while a tool is open. Validation, permissions, queue acknowledgements, retry, cancel, drafts, the `beforeunload` guard and the Pending, Uploading and Synced states are the existing implementation. After a successful save the diary returns to its last page and the new memory settles in. |
| Secondary | Settings, entry detail and the AI review dialog use the same paper surfaces. |

## How the notebook works

- **Fixed logical canvases.** A spread is 1473×1025 book units and a single page 1048×1417. Page content is laid out in a fixed-width canvas (580 or 340 units, on a 28.8-unit ruled line) and the whole canvas is scaled with `transform: scale`. Composition therefore never depends on the viewport, and text always sits on the printed rules.
- **Deterministic pagination** (`src/diary/compose.ts`). Content is split into atoms (heading, text, print, cassette, film frame). Text lines are measured in an off-screen host with the real fonts. Atoms are packed greedily, text splits at word boundaries, a heading never stays behind its content, and a spread can force a break. The page assignment is derived from the data on every render. No coordinates are stored. Per-entry tilt, tape and cassette colour come from a hash of the entry or asset ID.
- **Layouts.** A short text with one attachment sits beside it. Text-only, several photos and long entries flow onto more pages. Narrow screens use one page at a time.
- **Page turning.** CSS 3D with a hinge origin, back faces and layered shadows. Variants are open, close, turn (directional) and flurry (distant jump). The previous page is kept as an inert ghost while a leaf turns. The latest route always determines what is visible, repeated keys stay fast, and links, media controls and text selection never turn a page.
- **Date choreography.** An archive pick flies a tab to the bookmark, then turns the book or closes and reopens it for distant days. Entries settle in order.
- **Reduced motion.** `prefers-reduced-motion` removes leaves, ghosts and keyframes. Navigation is immediate. Reels turn slowly while a real player is playing.
- **Media.** Polaroids open a lightbox. Cassette reels turn only while the real `<audio>` element plays. Film frames wrap the real `<video>`. Private bytes still go through the authenticated player and service-worker grant.

## Sources and assets

- Notebook artwork is the supplied set in `web/public/assets/`. The app ships optimized WebP derivatives in `web/src/diary/art/`. The build removes the full-resolution PNGs from `dist/assets` (`web/vite.config.ts`), so only the derivatives are deployed.
- Fonts are hosted locally in `web/src/diary/fonts/`: Caveat (handwriting), Fraunces (display) and DM Sans (utility), each with Latin and Latin Extended subsets for Turkish. All three are SIL Open Font License families.
- The service-worker shell now also precaches hashed `.webp` and `.woff2` files so the cover and fonts work offline. It remains shell-only. Journal data and media are never cached.

## Checks

```powershell
npm.cmd --prefix web test            # unit tests, including pagination
npm.cmd --prefix web run build       # type-check, production build, service worker
npm.cmd --prefix web run test:diary  # disposable API, synthetic data, headless Chrome
```

`test:diary` asserts the closed cover and its three links, each intro section, opening today, bounded month reads, turning and its stop on the last page, selection not turning, the last archive choice winning, a distant jump, original/refined switching, write-and-return, cassette reels turning only on playback, reduced motion and the phone layout.

`npm run test:browser` (the pre-UX.1 suite) still targets the previous interface, for example the `.entry` journal cards, and stops at its first journal assertion. It needs to be rewritten for the notebook before it can gate a release. The backend, queue, media and AI contracts it covers were not changed in UX.1, and their unit and backend tests pass.

## Known limits

- The page-turn and cover-hinge effects use CSS 3D. They were checked in Chromium only. Safari and Firefox rendering, and low-end phone frame rates, are open (DQA-018).
- Handwriting is a font, not user handwriting. Long words and unusual scripts fall back to the system font.
- Spread mode needs about 1280×720. Below that the notebook shows one page.
- Record, camera and dictation need browser permissions and hardware that the headless checks did not exercise. They were only checked up to the permission prompt, as before.
