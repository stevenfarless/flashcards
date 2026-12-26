# Public-release sign-off checklist

This is the actionable checklist for issue #48, "Public-release readiness
checklist (release sign-off)". It records what is already verified, with
pointers to the evidence, and what is still blocked or owed, with what
"done" looks like for each item and who or what unblocks it.

**Sign-off has NOT happened.** Issue #48 stays open until every item
below is checked. Nothing in this document should be read as a claim
that the public release is signed off.

Last audited against the repository and issue history on 2026-12-25,
at main `d12af62` (latest release v0.13.1).

## Already verified

- [x] **CI and Pages deploy green on main.** The CI workflow and the
  "Deploy to GitHub Pages" workflow both succeeded on `d12af62`, and
  the live site at https://stevenfarless.github.io/flashcards/ returns
  HTTP 200.
- [x] **Privacy and self-hosting docs landed.** PR #233 (merged
  `868688e`) added [privacy.md](privacy.md) and
  [self-hosting.md](self-hosting.md) and fixed the overstated
  `index.html` meta description tracked in #47.
- [x] **Abuse controls audited and the genuine gap fixed in-repo.**
  Per the audit recorded on #47 (2026-12-25):
  - Upload/import validation: `src/importers/limits.ts` caps file size
    by type, zip entries/expanded size/compression ratio, database
    size, note/card/revlog counts, media count and sizes, and CSV
    rows, and rejects unsafe media names. Media never leaves the
    device, so there is no server upload surface.
  - Pagination: sync pulls page by `(receivedAt, id)` cursors at
    `PULL_PAGE_SIZE` (500) in `src/sync/firestoreTransport.ts`;
    gap-fill queries are ordered and paginated in
    `src/sync/firestoreBackend.ts`. No unbounded list query remains.
  - Quota-exhaustion degradation: backoff with full jitter, hourly
    probe on `resource-exhausted`, local data and outbox preserved
    (see [firebase-sync.md](firebase-sync.md), "Backoff and quota").
  - Per-user quotas / rate limits are not expressible in Firestore
    rules and there is no server to enforce them; the accepted
    posture is the documented registration pause plus quota
    degradation ([firebase-sync.md](firebase-sync.md),
    "Registration pause").
  - Payload-shape validation in `firestore.rules` was added by
    PR #234 (merged `d12af62`), with emulator rules tests. Deploying
    those rules to the live project is still owed; see below.
- [x] **Import limits implemented.** Covered by
  `src/importers/limits.ts` as above.
- [x] **Export implemented, automated format checks passing.**
  `.apkg` deck export and `.colpkg` full-collection export pass the
  automated checks in `tests/export-round-trip.test.ts` (integrity,
  referential integrity, media manifest, value ranges, and
  `.apkg`/`.colpkg` agreement). See
  [export-round-trip.md](export-round-trip.md). The Anki backend
  import pass (Anki 26.11, 2026-12-25) and the Anki Desktop GUI
  pass (26.11, 2026-12-26) are verified there; only audible sound
  confirmation remains; see below.
- [x] **Supporting docs current.** [firebase-sync.md](firebase-sync.md),
  [firebase-auth.md](firebase-auth.md), [ios-storage.md](ios-storage.md),
  [licensing-provenance.md](licensing-provenance.md),
  [scheduler-parity.md](scheduler-parity.md), [glossary.md](glossary.md),
  and the ADRs in [adr/](adr/) are in the repository.
- [x] **Guest (signed-out) use works live.** The deployed app loads
  and runs without an account; signed-out collections stay in the
  browser's IndexedDB (see [privacy.md](privacy.md)).
- [x] **Phone-width (390px) verification.** Checked 2026-12-26
  against a local production build (`npm run build`, distribution
  check passed) of main `b209983` (PR #236 merge), served locally
  and driven in headless Chromium (Playwright) at a 390x844
  viewport with mobile emulation and touch; `innerWidth` was 390
  on every screen. Screens checked: Decks (bottom navigation
  visible), note editor (front/back fields, Add card), Decks after
  adding (1 new / 1 due), Study front (tour overlay fits, Skip
  works), Study answer (Again/Hard/Good/Easy all visible with
  intervals; grading Good succeeded), after-grade summary, Browse,
  Stats, and Settings. On every screen the document and body
  `scrollWidth` were 390, no element extended past the right edge,
  and there were no page errors; study-answer and settings
  screenshots showed no clipping or overlap. Limit: this verifies
  the exact code of the deployed main commit at 390px, not the
  live URL at 390px; the live deploy of `b209983` was separately
  verified CI/Pages green with HTTP 200. It does not replace the
  real-iPhone acceptance in #39.

## Blocked or owed

Each item stays unchecked until its "done" condition is met and
recorded on the linked issue.

- [ ] **Live fresh-user acceptance run (#47, sign-off under #48).**
  Done looks like: a fresh user registers, imports an `.apkg`,
  studies offline, syncs to a second device, and deletes the
  account, with each step verified in a live run against the
  deployed app and recorded on #47/#48. Unblocked by: the sync and
  account live verification in #34/#35. This is the Phase 7
  acceptance run #48 exists to sign off.
- [ ] **Deploy PR #234's updated Firestore rules to the live
  project.** Done looks like: the `firestore.rules` at `d12af62` (or
  later) deployed to the live Firebase project and confirmed in
  effect, recorded on #35. Unblocked by: the #34/#35 live
  verification work, which owns live-project changes. Until then the
  payload bounds exist in-repo only.
- [ ] **Sync and account live verification (#34, #35).** Done looks
  like: Firestore sync transport (#34) and security rules, account
  deletion, quotas, and registration-pause (#35) verified live, and
  those issues closed. Unblocked by: the live verification work
  already tracked there; several items above ride on it.
- [ ] **Real-iPhone acceptance (#39).** Done looks like: the iOS PWA
  checks in #39 (install/startup image, airplane-mode study,
  kill/relaunch, storage persistence, update prompt) performed on a
  real iPhone and recorded. Unblocked by: access to a real device
  for the test pass.
- [ ] **Flush-on-answer kill trials (#17).** Done looks like: the
  20 kill trials specified in #17 completed on device with no lost
  answers, recorded on #17. Unblocked by: a real device and the
  trial pass.
- [ ] **Licensing legal review (#80).** Done looks like: the
  source-provenance and dependency-license ambiguities in #80
  resolved with qualified legal review and recorded. Unblocked by:
  qualified legal review; this is not closable from the repository
  alone.
- [ ] **Retire Cloudflare sync (#38).** Done looks like: the legacy
  Cloudflare sync path removed after Firebase sync is fully
  verified live. Unblocked by: #34/#35 live verification completing
  first. Do not retire it before then.
- [ ] **Real Anki Desktop import round-trip.** Backend import is
  verified (Anki 26.11 backend, 2026-12-25; see
  [export-round-trip.md](export-round-trip.md)): both formats import
  into fresh collections with counts, scheduling, history, and media
  preserved and a clean database check. The GUI pass is also done
  (Anki Desktop 26.11 in a headless Linux VM, 2026-12-26): both
  formats imported through `File > Import` into fresh profiles with
  matching counts, cards render in Browse Preview with the image
  visible, sound plays through Anki's mpv player from the profile
  media folder, and `Tools > Check Database` reported no problems
  in both profiles; the GUI cells in the results table are filled
  in. What remains: the VM has no audio device, so playback went to
  a null output and was not heard. Done looks like: the sound card
  played in Anki Desktop on a machine with speakers and actually
  heard. Unblocked by: any desktop with Anki installed and audio
  output.
- [ ] **Text-to-speech audible check.** Done looks like: a
  `{{tts ...}}` card played on the live app and actually heard,
  including the autoplay path, recorded. Unblocked by: a device or
  browser session where audio output can be confirmed by ear;
  automated tests cannot close this.

## Sign-off

- [ ] **Final sign-off.** Done looks like: every item above checked,
  the acceptance run recorded, and #48 closed with a comment citing
  the evidence for each item. Until then, #48 stays open and this
  checklist is the record of what remains.
