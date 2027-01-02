# Flashcards

**Study your Anki decks on your phone or desktop for free, with FSRS
scheduling and no account required.**

**[Open the app](https://stevenfarless.github.io/flashcards/)** ·
**[Import an Anki deck](https://stevenfarless.github.io/flashcards/#/import)**

No account needed: choose "Continue without an account" and your cards
stay on your device. Signing in is optional and syncs your decks and
review history between devices. No subscription, no ads. The app installs
as a PWA on iPhone and Android and runs in the browser on desktop.

| Decks | Study |
|---|---|
| ![Decks screen on a phone](docs/screenshots/decks-phone.png) | ![Study screen on a phone](docs/screenshots/study-phone.png) |

## Best for / Not for

**Best for**

- Studying Anki decks on an iPhone without paying for an app, or on
  Android or in a desktop browser with nothing to install.
- Starting out: simple defaults, a built-in sample deck you can study
  right away and delete any time, a short guided tour, and starter decks
  linked from the import screen.
- Keeping your cards on your own device, with optional sign-in sync and
  a full backup export any time.

**Not for**

- AnkiWeb sync. It is not implemented. Sync here goes through this app's
  own optional account and covers text and data only.
- Anki add-ons. None of them run in this app.
- Decks that depend on heavy template JavaScript. Card scripts are
  stripped for safety, so those decks may not render or behave the way
  they do in Anki.
- Media that follows you between devices. Images, audio and fonts stay
  on the device that imported them; to move them, export the deck or a
  full backup and import that package on the other device.

Anki is a trademark of Ankitects Pty Ltd. This is an independent project and
is not affiliated with or endorsed by Ankitects.

Flashcards began as a fork of
[mlynchdev/anki-flashcards-web](https://github.com/mlynchdev/anki-flashcards-web).
It is now an independent product, developed on its own roadmap and released
on its own schedule. The upstream project's MIT license notice is retained
in [LICENSE-MIT](LICENSE-MIT) for the portions that originated there; this
project's original contributions are licensed under the GNU General Public
License v3.0 only (GPL-3.0-only). See [License](#license) below.

## Screenshots

| Browse | Stats |
|---|---|
| ![Browse screen on a phone](docs/screenshots/browse-phone.png) | ![Stats screen on a phone](docs/screenshots/stats-phone.png) |

![Decks screen on desktop](docs/screenshots/decks-desktop.png)

![Study screen on desktop](docs/screenshots/study-desktop.png)

## Look and feel

Anki's scheduling and deck format are the standard this app is built to
match, and it gets full credit for both below. The interface is where
this app goes its own way. Anki was built first as a desktop tool with
deep options, and its screens reflect that. This app was designed to
feel like a modern phone app instead.
Whether it looks better is a matter of taste, and the screenshots above
let you judge. The choices behind it are concrete:

- Four tabs with plain labels: Decks, Browse, Stats, Settings. The
  deeper options wait behind one Advanced switch in Settings instead of
  crowding every screen.
- The study screen is mostly card. Counts sit small at the top, the
  card flips and swipes to grade, and Again / Hard / Good / Easy are
  large buttons at the bottom with the next interval on each. Vertical
  space belongs to the card, not to toolbars.
- Phone and desktop each get their own layout. Tab bar, large titles,
  and grouped lists on the phone; a sidebar with search and a deck grid
  on desktop. Neither is a scaled copy of the other, and neither is the
  reduced version.
- Dark mode follows your system, or you can pin light or dark in
  Settings. Card text is contrast-checked so imported decks stay
  readable on the dark card surface.
- Small animations throughout: screens slide in, the card flips in 3D,
  a graded card flies off, progress bars and rings fill smoothly. They
  respect the reduced-motion setting on your device.

None of that changes what the app is: an Anki-compatible study tool.
It just means daily reviewing feels like the other apps on your phone:
open it, tap Study, grade cards, done.

## What it is

Anki's scheduling is the best there is, and its deck format is the standard
everybody shares. This app exists for the cases where price or convenience
gets in the way, such as studying on an iPhone, where the official app
costs $25, or in any modern browser with nothing to install.

It keeps the parts that make Anki great: the deck format and the
scheduling. Your
`.apkg` files import as-is, with your scheduling state, review history, and
media. Reviews run on FSRS-6, the same algorithm Anki uses by default, and
SM-2 is there if you prefer the older one. Your cards live on your device in
IndexedDB, and you can export a full backup any time. If you sign in, your
decks and review history also sync through Firestore so a second device sees
the same collection. Images, audio and fonts stay on the device that imported them.

## Simple by default, advanced when you want it

Out of the box the app is simple: one switch in Settings turns on Advanced
mode, and everything else appears. The defaults come from what long-term
Anki users actually settle on: FSRS on, 90% desired retention, 10 new cards
a day, reviews uncapped, learning steps of 1 and 10 minutes.

On first run you can study a small built-in sample deck that teaches how
grading works, import a deck, or create your own cards; a short guided tour
walks you through your first study session. The import screen also links
starter decks if you're starting from scratch, including a free 1,000-card
Spanish core deck and a 9,000-sentence follow-up, plus the full AnkiWeb
shared-deck library. The sample deck is a normal deck: delete it whenever
you like and it will not come back.

## Features

**Scheduling**
- FSRS-6 (Anki's current default), ported from ts-fsrs and checked against it in tests. SM-2
  (Anki's legacy algorithm) can be selected in Settings.
- Learning and relearning steps follow Anki's rules: Hard on the first step averages the first
  two steps, and interday steps are due at the start of a day.
- Again / Hard / Good / Easy, with the next interval shown on each button. Fuzz is seeded per
  card, so the preview matches the interval you actually get. The load balancer levels daily
  workload the way Anki's does, with per-preset easy days in deck options.
- New and review daily limits apply per deck and to parent decks. By default the review limit
  also caps new cards, as in Anki v3. Custom Study can raise today's limits.
- Configurable day rollover hour, learn-ahead limit and maximum interval.
- Leech threshold, with tag-only or suspend as the action.
- Sibling burying (new, review and interday-learning siblings), with automatic unbury at day
  rollover.
- Desired retention and FSRS parameters per preset. "Optimize parameters" fits the 21 FSRS
  weights to your review history in a Web Worker, with an optional per-preset
  "Ignore reviews before" date cutoff.
- SM-2 options: starting ease, easy bonus, interval modifier, hard interval, lapse multiplier,
  minimum interval.

**Studying**
- Deck list with collapsible subdecks and labelled new / learning / due counts.
- Study screen: a centred card you flip and swipe to grade, rating buttons with real
  intervals, remaining counts, and a finished state that tells you when your next review is
  due. Answer time is recorded per card, capped at 60 s.
- Tap zones (left / center / right, separately for question and answer side) and swipe gestures
  (left / right / up / down). All are configurable.
- Desktop keyboard shortcuts: space/enter, 1–4, `u` undo, `e` edit, `i` card info, `-` / `=`
  bury card / note, `@` / `!` suspend card / note, `*` mark, Ctrl+1–7 flags, `r` replay audio.
- Multi-level undo.
- Flags (7 colours), mark, bury, suspend, reset to new, set due date, delete, edit the current
  note, and card info with the full review history.
- Cloze deletions (`{{c1::text::hint}}`, including deletions nested inside other
  deletions), Anki templates (`{{Field}}`, `{{FrontSide}}`,
  conditionals, `cloze:`, `hint:`, `text:`, `furigana:`), and note type CSS isolated in a
  shadow DOM.
- Type-in-the-answer cards (`{{type:Field}}`, including `type:nc:` to ignore diacritics,
  `type:ci:` to ignore case, and `{{type:cloze:Text}}` on cloze types): type on the
  question side, Enter or Show answer reveals Anki's character comparison
  (`typeGood`/`typeBad`/`typeMissed`). Grading stays manual, as in Anki.
- Image occlusion (Anki's built-in note type): draw rectangle, ellipse, and
  polygon masks on an image, add text annotations, rotate rectangle, ellipse, and text shapes, group masks
  onto one card, Hide All or Hide One mode, Header and Back Extra fields,
  and a Show/hide masks button on the answer side. Imported Anki
  image-occlusion notes study the same way, and notes created here open in
  Anki's mask editor. Images stay on the device, like other media.
- LaTeX math in fields, rendered like Anki's MathJax: `\(...\)` inline and
  `\[...\]` display (including `\ce{...}` chemistry), plus the legacy
  `[$]…[/$]`, `[$$]…[/$$]` and `[latex]…[/latex]` forms rendered best-effort.
  Dollar delimiters stay literal, as in Anki. The typesetter loads only for
  cards that contain math and works offline; invalid TeX shows its source.
- Images and `[sound:…]` audio from imported packages.
- Text-to-speech in templates (`{{tts en_US:Front}}`, with Anki's `voices=` and
  `speed=` options, `{{tts en_US:cloze-only:Text}}`, the
  `[anki:tts lang=en_US]…[/anki:tts]` block form, and `{{tts-voices:}}` to list
  voices): a speaker button on the card speaks the field with the device's
  built-in voices, offline where the platform provides them. With "Play audio
  automatically" on, it also speaks when the side is shown.
- Practice recording while studying: tap Record, say the word, tap Stop, then
  Play mine to compare with the card audio or speech. The clip is kept in
  memory for that card only and is never saved; grading or leaving the card
  throws it away. Browsers that cannot record do not show the button.
- Saved recordings in the note editor: tap the microphone in the editor
  toolbar to record pronunciation (or a line you just heard) onto a new or
  existing card, preview the take, and attach it to a field. A field can
  hold several recordings — an added take plays after the original, in
  field order, on Listen, autoplay, and replay. Recordings are ordinary
  card audio: they export with the deck in `.apkg`/`.colpkg`, and like all
  media they stay on the device that recorded them and do not sync.
  Recording prefers mp4/aac where the browser offers it, the format Anki
  plays on every platform.

**Browse and edit**
- Browser with Anki search syntax: `deck:`, `tag:`, `is:due|new|learn|review|suspended|buried|marked|leech`,
  `flag:`, `rated:n[:ease]`, `introduced:`, `added:`, `edited:`, `prop:ivl|due|reps|lapses|ease|pos|s|d|r`,
  `note:`, `card:`, `nid:`, `cid:`, `re:`, `w:`, `field:value`, wildcards, `or`, `-`, parentheses.
- Sort by date added, due, sort field, interval, ease, reviews, lapses or modified. Toggle
  between a cards view and a notes view.
- Bulk actions: suspend, bury, flag, change deck, change note type, add / remove tags, mark, set
  due date (also as a range), reposition, forget, delete, export, and creating a filtered deck
  from the selection.
- Add and edit notes with Basic, Basic (and reversed card), Cloze, Image
  Occlusion, or any imported note type, with a cloze button, a mask editor,
  a tag input with autocomplete and a live preview.
- Tags screen: rename (child tags are renamed too) and delete.
- Note type editor: rename, add and remove fields, edit templates and CSS, add and remove card
  types, clone, and delete note types (with their notes and cards).

**Decks**
- Deleting a deck shows an Undo button for a few seconds. Nothing is
  removed for good until that window closes.
- Option presets shared between decks: clone, rename, remove, apply to subdecks.
- Study a parent deck as one shuffled pool. In the parent's options, set "New card gather order"
  to "Random cards" and "Review sort order" to "Random". New cards and
  reviews from every subdeck are then mixed instead of arriving one section at a time. The
  shuffle stays stable for the day, and each subdeck's daily limits still apply.
- Filtered decks with any search, a limit, an order (random, due, added, interval, lapses,
  lowest retrievability), and rescheduling on or off (off is preview mode). Rebuild and empty.
- Custom Study: extra new cards, extra reviews, forgotten cards, review ahead, preview new
  cards, cram, weakest cards.

**Statistics**: today, future due forecast, reviews per day (count or time), card counts,
interval / ease / difficulty / stability / retrievability distributions, a calendar heatmap with
streaks, hourly breakdown, answer buttons, true retention table. Each can be scoped to a deck
and a period.

**Settings**: theme (system / light / dark), card font size, scheduler, button intervals,
remaining count, fuzz, rollover hour, learn-ahead, gesture mapping, and a manual update
checker that tells you plainly whether a new version is ready.

## Data storage and iPhone Safari

The collection is stored locally in IndexedDB, in a per-account database when signed in. When signed in, review events and collection data also sync to Firestore; media stays on the device. Export backups regularly, especially before changing browsers, reinstalling the app, or clearing website data.

On iPhone, Safari's Intelligent Tracking Prevention can remove script-writable website data, including IndexedDB and service-worker data, after seven days of Safari use without interaction with the site. A Home Screen web app is exempt from that specific seven-day cleanup rule. Its storage is isolated from Safari's browser context, so install the app first and then use its Home Screen icon consistently.

See [iOS Safari storage and backup guidance](docs/ios-storage.md) for the installation steps, storage behavior, and backup precautions.

On Android the app is a standard installable PWA: open it in Chrome and
use the "Install app" row in Settings when Chrome offers the install
prompt, or Chrome's own install menu item. It has not yet been through
an acceptance pass on a real Android phone, so treat Android as
expected to work rather than proven; reports from Android users are
welcome. The same real-device acceptance pass is still pending on
iPhone.

## Sync

Device sync over Firestore is live, and Firestore is the only sync
transport. Sign in with email and password or with Google, and review
events and collection data sync between devices through the app's Firebase
project (`flashcards-ab977`). **Sync covers text and data only — images,
audio and fonts do not sync.** They stay on the device that imported
them, so a second device that signs in sees the same decks, cards and
review history, but cards that reference media show a placeholder
naming the missing file instead of the image or audio itself. To move
media to another device, export the deck (`.apkg`) or a full backup
(`.colpkg`) on the device that has the files and import that package on
the other device; the imported media then lives on that device too.
Each account keeps a separate
collection on the device, and using the app signed out keeps everything
local. There is no server deck-content source: deck content arrives by
import or local creation, then syncs through Firestore like the rest of
the collection. (The upstream Cloudflare Worker and its D1 deck-content
database were never deployed by this project and were removed in #38.)
See docs/firebase-sync.md for the current state and docs/firebase-auth.md
for sign-in.

## Privacy and self-hosting

Signed out, your collection stays in your browser on your device. Signing
in syncs decks, notes, cards, review history, and settings through
Firebase; images, audio and fonts never leave the device that imported them. The
app has no ads, analytics, or tracking. The app itself explains who runs
it, where data lives, and how to export everything and leave — see "Who
runs this and where your data lives" on the sign-in screen or in Settings.
See [docs/privacy.md](docs/privacy.md) for the full description, including
export and account deletion.

To run your own copy — static hosting, with optional sign-in and sync
through your own Firebase project — see
[docs/self-hosting.md](docs/self-hosting.md). The public-release
sign-off status is tracked in
[docs/release-checklist.md](docs/release-checklist.md).

## Import and export

| Format | Notes |
|---|---|
| `.apkg` / `.colpkg` | Anki packages, both the legacy (`collection.anki2/anki21`) and the current zstd format (`collection.anki21b`). Imports notes, note types, decks, deck options (presets, including FSRS weights, from both the legacy and current formats), scheduling state including FSRS memory, review history and media. |
| `.anki2` | A bare Anki collection file. |
| `.db` | A local SQLite card store file (`decks`, `sources`, `cards` tables). Plain text is converted to HTML. |
| `.csv` / `.txt` | Delimiter is detected automatically. Anki's `#separator`, `#html`, `#tags column` and `#deck column` headers are honoured. |
| `.json` | A backup made by this app (replace or merge). |

Re-importing a file updates notes that have the same GUID instead of duplicating them.

The app exports a deck as `.apkg` and the full collection as `.colpkg`, both
with scheduling, review history and media. The exported packages pass
automated format checks in CI and a manual import pass in Anki Desktop
(see docs/export-round-trip.md; audible sound confirmation is the one
remaining check there). It also exports a full backup
(JSON, including review history and media), a per-deck backup, and notes as
tab-separated text that Anki can import.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # vitest: scheduler, FSRS, search, collection, importers, stats, optimizer
npm run typecheck
npm run build      # outputs dist/ and fails if any deck data file ended up in it
```

The stack is Vite, Preact and TypeScript. The other dependencies are sql.js (reading SQLite in
the browser), fflate and fzstd (unpacking Anki packages), idb, DOMPurify, KaTeX (LaTeX math,
loaded lazily) and the Firebase SDK
(Auth and Firestore). ts-fsrs is a dev dependency, used only to cross-check the FSRS
implementation. See THIRD_PARTY_NOTICES.md for upstream attribution and license information.

```
src/core/       data model, FSRS + SM-2 scheduler, search parser, collection store, stats, optimizer
src/importers/  apkg/colpkg, card store .db, CSV, JSON backup
src/exporters/  apkg/colpkg export
src/sync/       Firestore sync transport and the local-only sync client
src/ui/         screens (Preact)
tests/          unit tests
```

## Deployment

This project deploys to GitHub Pages. Two workflows run on every push to `main`:

- `CI` (`.github/workflows/ci.yml`): install, production dependency audit, license check,
  typecheck, tests, production build, and the Firestore security-rules tests against an
  emulator.
- `Deploy to GitHub Pages` (`.github/workflows/pages.yml`): builds and publishes `dist/`.

To deploy your own copy, fork the repo, enable GitHub Pages with the source set to GitHub
Actions, and push to `main`. The Vite `base` is set to `/flashcards/` for this repository's project
Pages; adjust it if you deploy under a different path.

Signed out, the app runs entirely from IndexedDB: study, import, and review history all work
from static hosting with no backend. Sync between devices is live for signed-in accounts; see
Sync above.

Version identity: the `version` in `package.json` is the release version. It is bumped in the
commit that gets tagged `vX.Y.Z` for a release (so builds between releases still report the
last release version, distinguished by their build commit), injected at build time, and shown
with the build commit in Settings under "App version". Bug reports should quote both.

There is no server component to deploy besides the optional Firebase
project: the upstream Cloudflare Worker, its D1 deck-content database, and
its Durable Object sync store were removed in #38, and no code path
references them.

## Project planning

The roadmap lives on the [project board](https://github.com/users/stevenfarless/projects/4): phases, milestones, and issues for Simple mode, import parity, export, sync, and release readiness.

## Not implemented

- Sync with AnkiWeb is not implemented.
- Syncing media files. Images, audio and fonts from `.apkg` imports stay in the browser that imported them.
- Card JavaScript (scripts are stripped for safety; image occlusion masks
  are drawn by the app instead).

## License

This project's original contributions are licensed under the GNU General Public License v3.0 only (GPL-3.0-only).
See LICENSE for the full text. Portions retained from the original MIT-licensed upstream project
remain under that license; see LICENSE-MIT. Third-party source attributions and applicable
licenses are documented in THIRD_PARTY_NOTICES.md. The file-level upstream comparison is in
[docs/licensing-provenance.md](docs/licensing-provenance.md). Anki is a separate project; this application
is independently developed and is not affiliated with or endorsed by Ankitects.
