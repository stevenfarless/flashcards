# Export round-trip verification

How to verify that the app's `.apkg` deck export and `.colpkg`
full-collection export actually import into real Anki Desktop — and
what is already proven automatically, so the manual pass only has to
cover what automation cannot.

## What the automated checks prove

`tests/export-round-trip.test.ts` opens each exported package directly
(raw SQLite + zip, never through the app's own importer) and asserts
Anki's format rules, verified against ankitects/anki @ c0067b0c:

- `PRAGMA integrity_check` returns `ok` on the exported
  `collection.anki2`.
- Referential integrity: every card's `nid` exists in notes, every
  note's `mid` exists in models, every revlog `cid` exists in cards,
  every card `did`/`odid` is in the decks JSON, every non-filtered
  deck's `conf` is in `dconf`, note field counts match their model,
  note guids are unique, card ordinals are inside their templates.
- Media manifest ↔ zip entries are bijective, and the manifest lists
  exactly the media the exported note fields reference — nothing
  missing, nothing unlisted, nothing unreferenced.
- Value ranges from Anki's own rules: card queue only in
  {-3,-2,-1,0,1,2,3} and consistent with the card type; `due`
  non-negative (timestamps for Learn-queue cards, day numbers for
  DayLearn-queue cards); card `ivl` non-negative; card factor 0 for
  new/learning cards and >= 1300 (Anki's `MINIMUM_EASE_FACTOR`) for
  review/relearning cards; revlog factor 100-1100 for FSRS rows
  (shifted difficulty x1000), ease x1000 for SM-2 review/relearning
  rows, 0 for SM-2 learning rows.
- The `.apkg` and `.colpkg` writers agree: exporting the same
  collection both ways produces identical notes, cards, revlog rows,
  deck/config/model entries, media manifest, and media bytes for the
  deck they share.

What the automated checks do NOT prove: that Anki itself accepts the
package, renders the cards, and schedules them the way the raw values
say it should. A hand-built package can satisfy every rule above and
still be rejected or misread by the real importer. The Anki backend
import pass below covers acceptance and scheduling values, and the
GUI Desktop pass below covers rendering, media, and the
`Tools > Check Database` menu path. The one part neither pass can
prove is that sound is audible: the GUI pass ran in a virtual machine
with no audio device, so playback was verified through Anki's player
to a null output, not by ear.

Already covered by the #30/#31 tests and not repeated here: basic
round-trip counts and dues through the app's importer, exact raw
due/queue/left values, note checksums, FSRS weight slots, media bytes,
and the 1,000-card scale export.

## Results

| Check | Automated (CI) | Anki backend 26.11 (2026-12-25) | Anki Desktop GUI 26.11 (2026-12-26) |
| --- | --- | --- | --- |
| `integrity_check` ok, both formats | Pass ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154)) | Pass (database check, see below) | Pass (Check Database, see below) |
| Referential integrity, both formats | Pass ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154)) | Pass (import + database check) | Pass (import + Check Database) |
| Media manifest ↔ zip bijective, both formats | Pass ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154)) | Pass (both media files landed) | Pass (both media files in profile media folder) |
| Value ranges (queue, due, ivl, factor), both formats | Pass ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154)) | Pass (values preserved, see below) | Pass (counts and deck new/learn totals as exported) |
| `.apkg` vs `.colpkg` agreement on the shared deck | Pass ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154)) | Pass | Pass (same decks, counts, and media in both profiles) |
| `.apkg` imports into a fresh profile | — | Pass (13 notes, 14 cards, 6 revlog, 2 media) | Pass (13 notes, 14 cards, 6 revlog, 2 media) |
| `.colpkg` imports into a fresh profile | — | Pass (14 notes, 15 cards, 6 revlog, 2 media) | Pass (14 notes, 15 cards, 6 revlog, 2 media) |
| Counts, intervals, ease, and review history match in Anki | — | Pass (one importer remap, see below) | Pass (counts match; values per backend pass) |
| Database check reports no problems, both profiles | — | Pass (`fix_integrity`, first run) | Pass (`Tools > Check Database`: "Database rebuilt and optimized.") |
| Cards render, image/sound play | — | — (no GUI) | Pass, except audibility: image renders; sound plays through mpv to a null output (no audio device in the VM, not heard) |

Automated checks pass on PR #67 ([CI run 48427157154](https://github.com/stevenfarless/anki-flashcards-web/actions/runs/48427157154):
15 test files, 215 tests, including the 3 new tests in
`tests/export-round-trip.test.ts`, plus `tsc --noEmit` and the
production build).

### Anki backend import pass, 2026-12-25

Verified with Anki's official Python package (`anki` 26.11 on PyPI,
build hash `3bd44804`), which bundles the same Rust backend (rslib)
as Anki Desktop. This is the real importer and database check, not
the GUI app: rendering, media playback, and the
`Tools > Check Database` menu path are covered by the GUI pass
below.

Method: representative packages generated by the app's own exporters
from the `tests/export-round-trip.test.ts` seed shape (new, learning,
day-learning, review with FSRS state and history, relearning,
suspended, buried, filtered-deck, and cloze cards; image and sound
media; 17/19/21-weight FSRS deck configs), with realistic past
timestamp ids. Each package was imported into a fresh empty
collection: the `.apkg` through `Collection.import_anki_package`
(scheduling and deck configs on), the `.colpkg` through the
backend's collection-package import, which replaces the collection.

Results, both formats: import succeeded with no error; note, card,
revlog, and media counts matched the export summary exactly
(`.apkg` 13/14/6/2, `.colpkg` 14/15/6/2); all decks arrived including
the `Parent::Child` subdeck, the filtered deck, and (`.colpkg`) the
second top-level deck; deck configs arrived with their FSRS weights
in the matching slots; intervals, ease factors, reps, lapses, FSRS
stability/difficulty, and absolute due dates were preserved; and
`fix_integrity()` (the backend database check behind
`Tools > Check Database`) reported no problems on the first run for
both collections. One importer remap to expect: on `.apkg` import,
Anki rewrote revlog button 3 (Good) to 4 on the learning and
relearning rows; intervals, factors, times, and row types were
preserved, and the `.colpkg` history was preserved exactly.

This pass found and fixed three exporter defects, each now covered
by a regression assertion in the export tests:

- Subdeck names were written with the 0x1f hierarchy separator
  (Anki's newer decks-table storage) instead of the schema-11 `::`.
  Anki's importer stripped it, flattening `Parent::Child` into a
  top-level `ParentChild` deck.
- When every review and day-learning card was due in the future,
  `crt` was written in the future. Anki's importer clamps a future
  package crt's age to zero, so every imported due landed early by
  that many days. `crt` is now clamped to the export day.
- Cards whose revlog was newer than their stored last-review time
  were exported without a matching `lrt`, which Anki's database
  check then had to add or correct. The exporter now writes `lrt`
  from the latest revlog row when it is newer.

### Anki Desktop GUI pass, 2026-12-26

Verified with the real Anki Desktop GUI (`aqt` 26.11 on PyPI, the
same release as the backend pass) running headlessly in a Linux
virtual machine under a virtual X display (Xvfb), driven
programmatically through the actual GUI paths: the `File > Import`
menu action, the import dialog, Browse with card Preview, the
preview dialog's Replay Audio button, and the
`Tools > Check Database` menu action. This is the real desktop app,
not a physical desktop: the only stubbed step is the native file
picker (the fixture path is supplied to it), because there is no
human to click it, and the machine has no audio device (see the
sound limit below). Each format got its own fresh profile with an
empty collection.

Method: representative packages generated by the app's own exporters
from the same seed shape as the backend pass (new, learning,
day-learning, review with FSRS state and history, relearning,
suspended, buried, filtered-deck, and cloze cards; 17/19/21-weight
FSRS deck configs), with a real PNG image and a real MP3 sound file
in place of the test seed's placeholder media bytes, so rendering
and playback had something real to show and play.

Results:

- `.apkg`: the import dialog defaults both "Import any learning
  progress" and "Import any deck presets" to off; with both turned
  on, the import summary reported "13 notes found in file. Of those:
  13 new notes imported." The profile then held 13 notes, 14 cards,
  6 revlog rows, the `Parent`, `Parent::Child`, and `Filtered`
  decks, and both media files in the profile media folder. (With
  the toggles left off, the same import lands with 0 revlog rows:
  learning progress is opt-in in the GUI, which is Anki's default,
  not an exporter defect.)
- `.colpkg`: Anki showed its "This will delete your existing
  collection and replace it with the data in the file you're
  importing" warning; after confirming, the profile held 14 notes,
  15 cards, 6 revlog rows, all decks including `Second` and the
  filtered deck, and both media files. The deck list showed Anki's
  normal "Your collection needs to be upgraded to the v3 scheduler"
  banner for a schema-11 collection package.
- Rendering: in Browse Preview, the review card's front and back
  rendered, and the back showed the imported image at its natural
  320x200 size. The sound card's back rendered with its play button.
- Sound: revealing the sound card's answer auto-played the sound
  and the Replay Audio button played it again, through Anki's mpv
  player (mpv 0.37), which loaded `audio.mp3` from the profile media
  folder and decoded it (mp3, 1.04s). The virtual machine has no
  audio device, so mpv's output was a null sink: the full player
  path is verified, but nobody heard it. Audible confirmation still
  needs a machine with speakers.
- Database check: `Tools > Check Database` in both profiles
  reported "Database rebuilt and optimized." with no problems.

## Manual procedure

Do both passes in a fresh Anki Desktop profile each, so nothing from
another collection can mask a problem. Create one with
File > Switch Profile > Add, and name it `Export check`.

Before each pass, export from the app and write down the export
summary the app shows (notes, cards, revlog, media counts, and the
deck name for the `.apkg`). Those numbers are the expected values in
the tables below. Use a collection that has at least one card in each
state if you can: a new card, a learning card, a review card with
history, and a card with an image or sound.

### Pass 1: `.apkg` deck export

1. In the fresh profile, choose File > Import and select the `.apkg`
   file. Note the import summary Anki shows (notes added, cards
   added) and compare it with the app's export summary.
2. In Browse (the Browse button or Ctrl/Cmd+B), check the deck is
   present with the expected name, including any subdecks, and that
   the sidebar card counts match the export summary.
3. Pick a review card, right-click it, and choose Info. Compare Due,
   Interval, and Ease with the card's values in the app. Open the
   review history at the bottom of the Info dialog and check the
   entries (date, rating, interval, ease) match the card's history in
   the app.
4. Pick a new card and a learning card and check their Info dialogs
   the same way (a new card shows its position as Due; a learning
   card shows a due time, not a day).
5. Open a card that has an image or sound and confirm the media
   renders or plays. A missing image or silent sound button means the
   media did not come across, even if the counts matched.
6. Run Tools > Check Database. It must report no problems.

| Figure | Expected (app export summary) | Where to check in Anki Desktop | Observed | Match? |
| --- | --- | --- | --- | --- |
| Notes added | | Import summary, then Browse note count | | |
| Cards added | | Import summary, then Browse sidebar counts | | |
| Deck (and subdecks) present | | Browse sidebar | | |
| Review card Due / Interval / Ease | | Card Info dialog | | |
| Review card history entries | | Card Info dialog, history table | | |
| New card position | | Card Info dialog | | |
| Learning card due time | | Card Info dialog | | |
| Image / sound renders | | Card preview or review | | |
| Check Database | No problems | Tools > Check Database | | |

### Pass 2: `.colpkg` full-collection export

1. In a second fresh profile, choose File > Import and select the
   `.colpkg` file. Anki warns that importing a collection package
   replaces the current collection; confirm it — the profile is
   fresh, so there is nothing to lose. Note the import summary.
2. In Browse, check that every deck is present, including empty decks
   and any filtered decks, and that the sidebar counts match the
   export summary. A missing empty deck is a real failure: the
   `.colpkg` is a backup, and a backup that drops empty decks is
   incomplete.
3. Repeat steps 3-6 of Pass 1 on a sample of cards from different
   decks (a review card, a learning card, a card in a filtered deck,
   a card with media).
4. Run Tools > Check Database. It must report no problems.

| Figure | Expected (app export summary) | Where to check in Anki Desktop | Observed | Match? |
| --- | --- | --- | --- | --- |
| Notes added | | Import summary, then Browse note count | | |
| Cards added | | Import summary, then Browse sidebar counts | | |
| All decks present, incl. empty and filtered | | Browse sidebar | | |
| Review card Due / Interval / Ease | | Card Info dialog | | |
| Review card history entries | | Card Info dialog, history table | | |
| Filtered-deck card placement | | Browse: card is in the filtered deck | | |
| Image / sound renders | | Card preview or review | | |
| Check Database | No problems | Tools > Check Database | | |

Notes on the total revlog count: Anki Desktop shows review history
per card (Card Info), not as one total, so the manual pass checks
history on a sample of cards while the automated checks prove the
total. If a sampled card's history is short or wrong, that is a
failure even if the counts matched.

## Known deviations to expect (not defects)

- The export's `crt` (collection creation stamp) is derived from the
  earliest due day in the export, clamped to the export day, because
  the app stores no creation time. The collection's Created date in
  Anki therefore reflects the export, not the original collection.
  Due dates and intervals are unaffected.
- On `.apkg` import, Anki rewrites revlog button 3 (Good) to 4 on
  learning and relearning rows. That is the importer's own remap,
  observed in the 2026-12-25 backend pass; the `.colpkg` history is
  preserved exactly.
- New-card positions are stored 0-based in Anki and 1-based in the
  app; the order is preserved, the numbers differ by one.
- FSRS weights are written in the slot matching the vector length
  (17 weights in `fsrsWeights`, 19 in `fsrsParams5`, 21 in
  `fsrsParams6`).
- App settings are not in either package; the JSON backup covers
  those.
- Importing a package whose media file has the same name as one
  already in the profile overwrites it; check media on a card you
  have not seen before if the profile was not fresh.
