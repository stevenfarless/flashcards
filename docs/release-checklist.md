# Public-release sign-off checklist

This is the actionable checklist for issue #48, "Public-release readiness
checklist (release sign-off)". It records what is already verified, with
pointers to the evidence, and what is still blocked or owed, with what
"done" looks like for each item and who or what unblocks it.

**Sign-off has NOT happened.** Issue #48 stays open until every item
below is checked. Nothing in this document should be read as a claim
that the public release is signed off.

Last audited against the repository and issue history on 2026-12-29,
at main `9657121` (v0.14.6; CI and Pages green, live site
HTTP 200).

## Already verified

- [x] **CI and Pages deploy green on main.** The CI workflow and the
  "Deploy to GitHub Pages" workflow both succeeded on `9657121`, and
  the live site at https://stevenfarless.github.io/flashcards/ returns
  HTTP 200.
- [x] **Live fresh-user acceptance legs (#47).** Verified 2026-12-28
  against the deployed app in headless Chromium with throwaway
  accounts (deleted after); evidence recorded on #47, #34, and #35:
  - Register in-app and sign in immediately, with no
    email-verification block.
  - Import a 3-card `.apkg` through the UI (3 new notes, 3 cards,
    1 deck), study and grade, and see the deck with the review
    reflected in a second fresh session (2 due, card Learning).
  - Create a deck and cards in one session and see them in a fresh
    second session after sign-in (about 10 seconds); studying in the
    second session recorded review events server-side (decks, cards,
    notes, notetypes, configs, settings, events, and counters all
    present under the account tree).
  - Study offline and reconnect: a card added and studied with the
    network off synced after reconnection, with both reviews intact,
    no duplicates in the UI, and no lost history in that run.
  - Offline app-shell reload: with the service worker activated, an
    offline reload launched signed in with the deck, studied offline,
    and reconnected to "Up to date" with nothing pending.
  - Delete the account in-app (twice): returned to sign-in,
    re-sign-in rejected, and all nine collections under the account
    tree read back empty server-side. Account deletion now
    re-authenticates before anything destructive (PR #251), so a
    stale login cannot leave a half-deleted account.
  - Rules isolation live: owner read/write of the account tree
    passes; cross-user read and write denied (403); anonymous read
    and write denied; owner write outside the account tree denied.
  - Not covered by that run: Google sign-in and real-iPhone Safari
    (see Blocked or owed).
  - Re-run 2026-12-29 against the live v0.14.2 deployment, headless
    Chromium, throwaway account deleted after: register, import the
    same 3-card `.apkg` (3 new notes, 3 cards, 1 deck), study and
    grade online, offline app-shell reload with an offline grade,
    reconnect to "Up to date", second fresh session at 390px seeing
    the deck with both reviews reflected (67% daily goal,
    `scrollWidth` 390), delete account, re-sign-in rejected with
    "Wrong email or password." Evidence recorded on #47, which is
    closed.
- [x] **Sync and account live verification (#34, #35).** The
  two-session sync, offline reconnection, rules isolation, and
  in-app account deletion legs above are the live verification those
  issues waited on. Both issues are closed (#34 on 2026-12-28,
  #35 on 2026-12-28 after the rules deployment below). Google
  sign-in live verification remains owed; see below.
- [x] **Retire Cloudflare sync (#38).** The upstream Cloudflare
  Worker, D1 deck-content database, Durable Object sync store,
  `httpTransport`, Worker marker, and server-content path are
  removed; Firestore is the only sync transport and guest/local use
  runs on a local-only client that makes no requests. Decision
  recorded in [firebase-sync.md](firebase-sync.md): the D1
  deck-content source is dropped, not replaced; deck content arrives
  by import or local creation.
- [x] **Privacy and self-hosting docs landed.** PR #233 (merged
  `868688e`) added [privacy.md](privacy.md) and
  [self-hosting.md](self-hosting.md) and fixed the overstated
  `index.html` meta description tracked in #47. The privacy contact
  method (GitHub issues, with an email address for account matters)
  and the effective date (December 28, 2026) landed in
  [privacy.md](privacy.md) via PR #255, closing #239.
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
    PR #234, with emulator rules tests, and those rules are now
    deployed to the live project; see below.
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
- [x] **Phone-width (390px) verification, including the live URL.**
  Checked 2026-12-26 against a local production build of main
  `b209983` at a 390x844 viewport (Decks, editor, Study front and
  answer, Browse, Stats, Settings; `scrollWidth` 390 on every
  screen, no page errors), and again 2026-12-28 on the live URL at
  390x844 with mobile emulation (Decks, Study, Browse, Settings all
  `scrollWidth` 390, no horizontal overflow). This does not replace
  the real-iPhone acceptance in #39.
- [x] **Text-to-speech invocation verified.** On 2026-12-28, both
  autoplay and the Listen button were verified live to call
  `speechSynthesis` with the correct text and language. Audible
  output was not verified (headless Chromium has no voices); see
  below.

- [x] **Payload-bound Firestore rules deployed live (#35).** The
  rules from main were published to `flashcards-ab977` on 2026-12-28
  and verified live with a throwaway account (deleted after): a
  normal record write passed (200), an oversized identity string
  (200 chars) was denied (403) where the previous rules had accepted
  it, anonymous read was denied (403), and owner read passed (200).
  The previous rules version remains in console version history as
  the rollback point. Evidence recorded on #35, now closed.
- [x] **Duplicate Default deck/config documents dispositioned
  (#250).** PR #248 stopped new duplicates from being minted per
  device. For accounts that already accumulated inert duplicates
  server-side, the owner decided on 2026-12-28 to leave them rather
  than risk destructive convergence code on pre-release accounts;
  #250 closed as wontfix, to reopen if a real user reports visible
  duplicate Default decks.

- [x] **Licensing review (#80, #242).** The provenance and
  dependency-license ambiguities were researched and recorded on
  #242, the findings fixed in PRs #258, #260, and #261 (v0.14.2),
  and the owner accepted the documented residual risks on
  2026-12-29; #80 and #242 are closed. The research was not
  qualified legal review, and the record on #242 says so.

- [x] **Account-management gaps closed (#276-#279).** Password reset
  (#276), password change while signed in (#277), email address
  change (#278), and sign-out scope with the other-device path
  (#279) are implemented and their issues closed. Sign-in method
  linking (#280) is also implemented and merged (PR #311, live in
  v0.14.6); only its live verification remains, below.

## Blocked or owed

Each item stays unchecked until its "done" condition is met and
recorded on the linked issue.

- [ ] **Real-iPhone acceptance (#39).** Done looks like: the iOS PWA
  checks in #39 (install/startup image, airplane-mode study,
  kill/relaunch, storage persistence, update prompt) performed on a
  real iPhone and recorded. Unblocked by: access to a real device
  for the test pass.
- [ ] **Flush-on-answer kill trials (#17).** Done looks like: the
  20 kill trials specified in #17 completed on device with no lost
  answers, recorded on #17. Unblocked by: a real device and the
  trial pass.
- [ ] **Google sign-in live verification, and redirect-based
  re-authentication for account deletion.** Google sign-in has not
  been tested live. Account deletion re-authenticates first
  (PR #251), and Google confirmation uses a redirect in the
  installed iOS app and when a popup is blocked or unavailable,
  resuming only after an in-app confirmation on return (#252,
  closed; unit-tested). Done looks like: Google sign-in verified
  live, and a Google account in the installed iOS app completing
  deletion end to end via redirect re-authentication on a real
  iPhone, with the half-deleted state still impossible. The same
  pass covers sign-in method linking (#280): a password account
  adds Google and a Google account adds a password, both methods
  then reaching the same account and collection, including the
  installed-iOS redirect round trip. Unblocked by: a Google
  account test pass on a real iPhone.
- [ ] **Audible sound confirmation (Anki Desktop).** Backend and GUI
  import are verified (Anki 26.11, 2026-12-25 and 2026-12-26; see
  [export-round-trip.md](export-round-trip.md)): both formats import
  into fresh profiles with matching counts, cards render in Browse
  Preview with the image visible, and `Tools > Check Database`
  reported no problems. Playback went to a null output in the VM
  and was not heard. Done looks like: the sound card played in Anki
  Desktop on a machine with speakers and actually heard. Unblocked
  by: any desktop with Anki installed and audio output.
- [ ] **Text-to-speech audible check.** Invocation is verified (see
  above); audible output is not. Done looks like: a `{{tts ...}}`
  card played on the live app and actually heard, including the
  autoplay path, recorded. Unblocked by: a device or browser
  session where audio output can be confirmed by ear; automated
  tests cannot close this.

## Sign-off

- [ ] **Final sign-off (#240).** Done looks like: every item above
  checked, the acceptance evidence recorded, and the owner giving
  explicit sign-off, with #48 closed citing the evidence for each
  item. Sign-off is the owner's call and cannot be delegated.
  Until then, #48 and #240 stay open and this checklist is the
  record of what remains.
