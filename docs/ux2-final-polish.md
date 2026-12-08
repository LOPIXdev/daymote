# UX.2 · Final desktop and mobile polish

UX.2 refines the UX.1 living diary before the interactive public demo. It changes only `web/`: no backend route, schema, authentication rule, sync path, media transfer, AI behavior, Android or Wear code. It adds no dependency and no demo infrastructure.

## What changed

| Area | Change |
| --- | --- |
| Archive (desktop) | Folder tabs and the Today tab overscan past the left screen edge and widen on hover or when open, so there is never a gap. Nothing moves except the hovered tab, and the focus ring is drawn inside the tab so the screen edge cannot clip it. |
| Sign-in | The rope and eyelet are gone. The global branding uses the official horizontal DayMote brandmark on a dark leather plate (the mark's white "Day" needs it); phones use the emblem. The privacy line now reads "Only the owner credential opens this diary. Entries are kept on your Daymote server." Below Sign in, a perforated stationery stub shows **Enter the demo**, **60-minute temporary session** and **No account needed. Your changes are temporary.** It is marked **Coming soon** and has no link, button or focusable element. It grants nothing and does not touch authentication. |
| Bookmarks | The date bookmark and the Original and Refined ribbons are drawn under the notebook art, so each base comes out from under a cover edge. On a spread the ribbons are horizontal swallowtails on the right edge, with labels that read left to right. The active one is longer and saturated, the inactive one is tucked in and muted, and hover slides it out. On a phone they hang from the bottom edge as tails with horizontal labels. An open spread sits a little left of centre so the ribbons stay on the desk. |
| Navigation | Back to the diary, Back to journal, Refresh, Close diary, Settings, Copy and the capture links are handwritten ink links with a hand-drawn arrow or circular arrow and a wavy underline that draws in on hover and focus. Behavior and accessible names are unchanged. |
| Memory detail | Sticky bar (it gains a paper backing only once scrolled), large handwritten time, a captured and received slip, a small-caps section label with an ink rule, original text on lined paper with a margin rule, the note as a taped slip, each attachment as a slip card with its technical details and handwritten actions, and delete as a berry outline action. All technical information and controls remain. |
| Archive (phone) | The Archive tab hangs from the top edge beside the emblem with a readable label. The drawer is about 82% of the width (max 300 px), opens over a scrim in about 0.4 s with staggered folders and closes faster. It is modal: the notebook, tray and header are `inert`, Escape and the close button close it, focus moves in and returns to the tab, and picking a date closes it and reveals the page. Focus rings are inset so the drawer edge cannot clip them. |
| Phone page | A single page now has 400 canvas units of width and 19 lines (was 340 and 16), so handwriting is about 21 px on a 20 px rule at 390 px. The printed rules follow the canvas line height. Polaroid, cassette and film frame use an 80% variant, one attachment can sit beside a short caption, and the media atoms take 8 lines instead of 9 or 10. |
| Capture (phone) | The four methods are one even row of 44 px or larger targets. The keyboard hint is hidden on touch devices. The page uses `interactive-widget=resizes-content`, so the sheet shrinks above the on-screen keyboard where the browser supports it. Dictate instead is an ink link. |
| Motion | The sheet rises from below on phones and slides from the side on desktop. Switching Original and Refined re-inks the live pages (translate, opacity and blur only). The drawer, ribbons, hand links and hover states have their own short timings. Reduced motion removes all of it. |

## Pagination on phones

The engine is the UX.1 one (`compose.ts`): deterministic, greedy, keep-with-next, text split on word boundaries. Only geometry and atom sizes changed (`geometry.ts`, `Journal.tsx`). With the synthetic day used in the checks, the day takes 6 phone pages instead of 8. Page 1 holds the day heading and two memories, page 2 holds a cassette and a film frame, and a long text continues across the next pages with its note. Entries stay in chronological order.

## Checks

`npm.cmd --prefix web run test:diary` now also asserts the sign-in changes, the archive tab touching the left edge on hover without moving, ribbon position and orientation, ink links, and, at 320, 360, 390 and 430 px, the Archive tab, the modal drawer and its focus, density, rapid navigation to the last page, touch-sized capture targets, text capture and no horizontal overflow.

## Known limits

- Everything was checked in headless Chromium with emulated viewports and touch. Nothing here claims behavior on physical iPhones or Android phones, Safari or Firefox (DQA-019).
- `interactive-widget`, scroll-driven animation (`animation-timeline`) and the `zoom` property are used progressively. Browsers without them keep a working, slightly plainer layout: the keyboard may cover the sheet's lower edge, the entry bar scrolls with the sheet, and phone media is full size.
- In landscape phones the notebook is small because the page art is portrait and height is scarce.
- The demo stub is a visual placeholder. The public demo (session storage, expiry, reset) is a later task.
