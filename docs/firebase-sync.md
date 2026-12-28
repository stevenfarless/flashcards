# Firestore sync transport (issue #34)

IndexedDB stays the local source of truth with a durable outbox; Firestore
is transport only. There is no `FirestorePersistence` implementation.
Companion spec: `FIREBASE_SYNC_DESIGN.md` rev 2 (§§1-11, §13, §14) and test
plan `SYNC_TEST_PLAN.md` are the design-time documents behind this
transport; they are not committed to this repo. This file summarises the
implemented behaviour, and `tests/firestore-sync.test.ts` is the
executable form of the test plan.

> **Status: live.** The Firebase project for this app exists
> (`flashcards-ab977`); Auth is verified live (issue #33) and Firestore sync
> is verified live against real Firestore (issue #138). The only other
> Firebase project on record is the RSS Reader's `rss-reader-8a16d`, which
> must not be reused. Live verification on 2026-12-28 (evidence recorded on
> #34, #35, and #47) covered two-session sync, offline study and
> reconnection, offline app-shell reload, rules isolation (cross-user and
> anonymous access denied), and in-app account deletion with the Firestore
> subtree emptied and re-sign-in rejected. Everything below marked
> "verified" was verified against the in-memory fake backend in
> `tests/firestore-sync.test.ts`, not against live Firestore, unless noted
> otherwise. Still owed: deploying the in-repo payload-shape rules bounds
> to the live project (#35; they are not in effect live), Google sign-in
> live verification, and the items in
> [release-checklist.md](release-checklist.md).

## Layout

```
users/{uid}/
  events/{eventId}        ReviewEvent / ManualEvent, append-only in sync (never updated; the owner may delete their own docs as part of account deletion)
  cards/{cardUid}         Derived card cache (from the event log)
  notes/{noteUid}         Note doc (rev-ordered, per-field merge on pull)
  notetypes/{uid}         Notetype doc
  decks/{deckUid}         Deck doc WITHOUT embedded today counters
  configs/{configUid}     DeckConfig doc
  settings/settings       Settings singleton (whole-doc LWW)
  tombstones/{store}:{uid} 90-day deletion records
  counters/{YYYY-MM-DD}   Derived absolute daily totals (cache, best-effort)
```

Document ids are deterministic: the event id / entity uid. Writes use
`set()`, never `add()`.

## How a sync runs (`FirestoreSyncClient`, `src/sync/firestoreTransport.ts`)

1. **Snapshot guard** (only when the last successful sync is over 90 days
   old): full re-pull of every record collection first, so a stale local
   copy cannot resurrect a delete whose tombstone was compacted. Local
   entities absent from the snapshot and absent from the tombstone set are
   removed locally and never re-pushed.
2. **Push events** in batches of 100, in `deviceSequence` order. Acks are
   per event: only `accepted` or `already-applied` events leave the outbox
   (`markEventsAcked`). A batch failure is treated as unknown-outcome and
   resolved by a `getAll` pre-check: already-written identical payloads are
   acked `already-applied`, missing docs are retried, and a differing
   payload under the same event id quarantines the op (never overwritten,
   never retried, surfaced in the console and in sync state).
3. **Push records** coalesced from the sync journal (latest state only).
   Record writes are upserts of identical bytes, so a retried batch is safe
   without a pre-check. Deletions delete the doc and write a tombstone.
   The built-in Default deck/config carry deterministic uids
   (`builtin-deck-1` / `builtin-config-1`, like the built-in notetypes),
   and a pristine Default record is not pushed on a device's first sync:
   that sync's pull first adopts the account's existing Default records
   (including pre-deterministic random-uid ones), so a new device never
   mints a duplicate Default deck/config document (#244). Studying on
   the new device before that sync does not change this: deck `today`
   counters are local bookkeeping (derived from the event log, plus this
   device's custom-study extras), so a write that changes only `today`
   neither bumps the deck's `rev` nor journals at normal priority, and
   the record stays pristine. A genuinely edited Default record before
   the first sync (renaming the deck, changing its preset or options)
   is the opposite policy, deliberately: local edits win, so the edited
   record pushes before the pull like any other edit. Against a
   deterministic-uid server record that upserts the one document;
   against a pre-deterministic random-uid record it pushes under the
   builtin uid and leaves the legacy document untouched, so the account
   keeps both documents rather than either side silently overwriting
   the other.
   Deck docs carry no `today` field: counters are derived from the event
   log. Revlog rows are not pushed as records; their events are the
   transport and replay materialises the rows.
4. **Pull** per collection in order (events, cards, notes, decks, configs,
   notetypes, tombstones, settings), 500-row pages ordered by
   `(receivedAt, eventId)` with a 5-minute lookback overlap. The lookback
   applies to the resume page only; later pages resume exactly after the
   previous page's last doc, so a window holding 500+ docs cannot
   re-deliver the same first page forever. Each
   collection's cursor is persisted only after its page is applied *and*
   flushed. Events replay through `applyReviewEvents` (Lamport order,
   deterministic re-derivation); a corrupt event is skipped alone and
   remembered, never wedging the page. Cards apply only when the row is
   missing and no delete event is in the log — the event log is
   authoritative for live cards. Notes merge per field (below). Other
   records order by `(rev, updatedBy)`, never by wall clock.
5. **Daily counter** (best-effort, outside event batches): absolute
   `newDone`/`revDone` derived from today's review events, with a
   counted-through marker. A retry sends the same values for the same log
   prefix; a counter from a shorter prefix is never written; a failed
   write is skipped (the log is authoritative). Once a day the stored
   counter is read back and repaired if it disagrees with the log.
6. **Gap sweep**: the per-device completeness vector records missing
   `deviceSequence` values; the sweep fetches them by device with the
   `(deviceId, deviceSequence)` composite index (`firestore.indexes.json`
   at the repo root — deploy it with
   `firebase deploy --only firestore:indexes --project flashcards-ab977` before the gap fill works
   on a real project; without the index the query fails with
   `failed-precondition` instead of silently returning a partial
   sample), paging the device's log 500 docs at a time in sequence order
   until every wanted sequence is found. A gap older
   than 7 days is declared lost and replay proceeds without it. Cards
   whose derived state may be affected are flagged `syncPending` until
   the gap fills or is declared lost.
7. **Daily full sweep**: re-pulls the last 24 h of every collection so
   late events from unseen devices are caught.

## Backoff and quota

Sync-loop backoff (§5): base 1s, x2, cap 60s, full jitter, reset on any
successful sync, in-memory only. Retried: `unavailable`,
`deadline-exceeded`, `aborted`, network errors, 429/503. Never retried:
`permission-denied`, `unauthenticated`, `invalid-argument`,
`failed-precondition`. `resource-exhausted` (quota) stops the loop, shows
the quota status, and probes hourly: on Spark the quota is shared across
all users, so a quota-exhausted day is a service outage for everyone and
local data simply waits.

What the user sees on quota exhaustion (issue #35): an in-flow note below
the deck list ("Sync is paused: the shared free quota is used up for
today. Your reviews are saved on this device and will sync tomorrow."),
plus the Sync row in Settings ("Sync paused — shared quota used up").
The note follows the storage-note pattern: in flow, said once, never an
overlay banner (#107). Reviews made during the outage are kept in the
local outbox and sync after the hourly probe succeeds — delayed sync,
never data loss (`tests/firestore-sync.test.ts`: reviews made during a
quota outage land exactly once after the probe).

## Security rules (issue #35)

`firestore.rules` at the repo root is the access boundary for synced
data. Client-side checks in the transport (create-only via the §3
pre-check, no overwrites) are not a boundary — any client can be
bypassed — so the rules are what keep one user's documents away from
every other user:

- Everything lives under `users/{uid}/`, and every rule requires
  `request.auth.uid == uid`. Unauthenticated access is denied outright.
- Events are append-only in sync: create with a valid wire shape
  (`v` 1–3, `kind` review/manual, `eventId` equal to the doc id,
  `cardUid`, `deviceId`, `deviceSequence` ≥ 1, `lamport` ≥ 1);
  no update. The owner may delete their own event docs,
  only as part of account deletion (see below): that weakens
  append-only for the owner alone — an owner can delete their own
  history — while per-user isolation still holds, since the rule
  requires `request.auth.uid == uid` and no other user gains anything.
  Sync itself never deletes an event.
- Record docs (cards, notes, notetypes, decks, configs) are upserts
  whose `uid` must equal the doc id and whose `v` is a schema version;
  the owner may delete them (tombstoning deletes the doc).
- `settings/settings` is the only settings doc. Sync never deletes it,
  but the owner may delete it as part of account deletion.
- Tombstones allow create and compaction deletes; an update is allowed
  only when the sole differing field is `receivedAt`, which the
  transport stamps with `serverTimestamp()` on every write — a retried
  tombstone write is therefore an identical rewrite, and any other
  rewrite is denied.
- Counters accept absolute values (`day` equal to the doc id,
  non-negative counts). Sync never deletes a counter, but the owner may
  delete one as part of account deletion.
- Payload shape is bounded (issue #47): identity strings (`uid`,
  `eventId`, `cardUid`, `deckUid`, `deviceId`, `updatedBy`, tombstone
  `deletedBy`/`deletedByEventId`) are at most 128 characters — real
  values are UUIDs or short builtin ids —
  record/event/settings docs carry at most 128 top-level keys (the
  widest real record, a deck config, is 37 at most with transport stamps),
  tombstone/counter docs at most 32, schema versions are plausible,
  records carry a non-negative `rev`, counter days are `YYYY-MM-DD`
  labels with counts at most a million. Content strings (note fields,
  templates, CSS) are deliberately not bounded below Firestore's own
  1 MiB document limit: legit imported decks carry large fields, and a
  tighter cap would deny real sync writes. Rules cannot measure total
  document bytes, count a user's documents, or rate-limit writes, so
  there is no per-user quota in rules; the shared-quota posture is the
  registration pause below plus quota degradation above.
- Nothing else is readable or writable: there is no rule for
  `meta/sync`, `devices`, `conflicts`, or `mediaMeta`, because the
  transport writes none of them, and the catch-all denies them.

Tests: `tests/firestore-rules.test.ts` runs the rules against the
Firestore emulator (`npm run test:rules`; CI `rules` job, Node 24 —
the rules library needs it). Deploy after project creation, from the
repo root: `firebase deploy --only firestore:rules --project flashcards-ab977` (indexes ship
alongside: `firebase deploy --only firestore:indexes --project flashcards-ab977`). The rules are
deployed for this app's project; until they are deployed, the transport
relies on client-side checks only — do not treat that as an access
boundary.

## Account deletion (issue #35)

Settings → Account → Delete account removes the account in stages
(`AccountSession.deleteAccount()`):

0. Re-authenticate. Firebase refuses to delete an Auth user whose
   sign-in is more than a few minutes old
   (`auth/requires-recent-login`); checking that after the subtree is
   gone would leave a half-deleted account — synced data wiped, Auth
   user alive, app still signed in. Password accounts confirm with
   their password, Google accounts confirm with Google, and a failure
   here aborts with nothing touched, so the user can retry in place.
   Google confirmation is a popup where popups work. In the installed
   iOS app (where popups are unreliable), and when a popup is blocked
   or unavailable, it is a redirect instead (#252): a
   pending-deletion intent (account uid and timestamps only, no
   credentials, 15-minute expiry) is persisted locally before leaving
   for Google, and on return deletion resumes only when the same
   account is signed in with a recent authentication *and* the user
   confirms once more in the app — never silently on load. Cancel,
   wrong account, an expired intent, or a confirmation that is no
   longer recent when the user confirms (recency is re-checked at
   that moment, inside a four-minute window) all clear the intent,
   delete nothing, and say so. A dismissed popup is a cancellation
   and does not fall back to redirect.
1. Stop sync, then delete the user's Firestore subtree — all nine
   collections, paged and deleted in batches
   (`FirestoreSyncClient.deleteAccountData()`), repeating the sweep
   until a pass finds nothing so a sync run already in flight cannot
   leave resurrected docs behind. The rules allow the owner to delete
   a doc in every one of the nine collections, so this stage can
   complete against real Firestore; without that, the first non-empty
   events/settings/counters batch would fail with permission-denied
   and the account could never be deleted.
2. Delete the Firebase Auth user. The stage-0 re-authentication is
   what satisfies Firebase's recent-login requirement for this.
3. Close and delete the account's local IndexedDB database
   (`anki-web-{uid-hash}`), drop the account from the device's
   known-accounts list, and show the sign-in screen.

A failure in stage 0, 1, or 2 aborts with the account signed in and
its local data intact, and sync restarts so the user can retry. The
one asymmetry: a stage-2 failure happens after the subtree is already
gone, so the retry finds an empty subtree and proceeds. A failure in stage 3 still ends signed-out (the account is
gone remotely); the local database is orphaned but unreachable, keyed
as it is by the deleted account's UID, and the error is reported.
Deleting an account never touches the legacy local-only database or
any other account's data. Deletion is a rare, user-initiated op: a
5,000-card account costs on the order of 15,000 reads and 15,000
deletes — nearly a day's delete quota.

## Registration pause (issue #35)

Admission control only, and the honest version of it: pausing new
registrations caps the user count, but it is **not** full protection.
If the existing users' combined usage exceeds the shared Spark quota,
Firestore still shuts off for the rest of the day for everyone —
including existing users. Nothing in the app can prevent that; there
is no per-user quota in Firestore and no server to enforce one.

Runbook for the owner (console-side; the app has no admin role):

- Watch usage in the Firebase console (Firestore usage tab) daily
  once the app is live. At roughly 80% of the daily write quota,
  pause new registrations: in Authentication → Sign-in method, turn
  off the Email/Password provider. That blocks new email sign-ups —
  and email sign-ins too, since Firebase has no sign-up-only switch;
  say so to users rather than pretending otherwise. Google sign-in
  cannot be paused separately from Google sign-up either; disabling
  the Google provider blocks both.
- Re-enable the provider the next day once usage has reset, or sooner
  if the spike was a one-off (e.g. several new-device initial syncs).
- If the quota is exhausted despite the pause, there is nothing to do
  but wait for the daily reset: the app degrades to local-only with
  the hourly probe (see "Backoff and quota" above). The only lasting
  remedies are fewer users, less syncing, or Blaze — and Blaze is
  ruled out.

## Conflicts

Note edits merge per field against the last pushed/pulled base
(`src/core/noteMerge.ts`). Disjoint field edits both apply; a tag added
on one side and untouched on the other applies; the same field edited
differently on both sides is recorded as a `SyncConflict` (both values,
kept local) in the account's IndexedDB meta. There is no resolution UI
yet: conflicts are listed via `FirestoreSyncClient.getConflicts()` and
must be resolved by a follow-up before they accumulate silently. A
notetype / field-count change concurrent with any field edit always
conflicts. Non-note records order deterministically by `(rev, updatedBy)`;
the §11 `headHash` transaction protocol is future work, not silent
wall-clock LWW.

## Session wiring

Firestore is the only sync transport. `AccountSession.replace()` creates a
`FirestoreSyncClient` for a signed-in account when Firebase is configured,
and a `LocalSyncClient` (`src/sync/client.ts`) otherwise: guest,
local-only, and signed-out sessions hold a client that never touches the
network and reports 'Local only'. `startServerSync()` (`src/ui/sync.ts`)
registers the push scheduler, interval, and online/visibility listeners
only for the Firestore client and is a no-op for the local-only client. A
generation counter closes the stop-start-stop race: a start superseded by
a stop or a second start registers nothing further.

## Deck content: no server source (decision, #38)

The upstream app served deck content from a Cloudflare D1 database through
its Worker. That path was never deployed by this fork, and the decision in
#38 is to drop it rather than replace it: the Worker, the D1 schema, the
server-content load, and the deterministic server-import ids are removed.
Deck content arrives by import (`.apkg`, `.colpkg`, `.anki2`, `.db` card
store, CSV, JSON backup) or local creation, lives in IndexedDB, and syncs
through Firestore like the rest of the collection. The local `.db` card
store import remains as a file format; it reads a file the user picks and
makes no network request.

## What is verified (fake transport) and what is not

Verified in `tests/firestore-sync.test.ts` (in-memory fake backend with
controllable faults): two-devices-offline convergence to identical state
and identical revlog (both delivery orders), clock-skew Lamport ordering,
duplicate-delivery idempotence, lost-response retry via pre-check
(`already-applied`, no duplicates, `receivedAt` unchanged), never-sent
retry (no pre-check), validation-failure batch (nothing acked),
backoff delay shape and cap, quota status + hourly probe, cursor resume
after a mid-pull kill, 5-minute lookback late delivery, gap detection +
fill + 7-day loss, delete-vs-concurrent-review convergence with
tombstone and no resurrection, per-field note merge and same-field
conflict recording, counter retry (no double count) and corrupted-counter
repair, snapshot guard after 91 days offline, and the
start/stop/start race in `startServerSync`.

Also verified: `tests/firestore-rules.test.ts` (Firestore emulator, CI
`rules` job) proves user A cannot read or write user B's documents in
any collection, events are append-only in sync (owner delete allowed
only for account deletion, and proved for all nine collections by a
dedicated test), tombstone rewrites are identical-only, and unused
collections are denied;
`tests/account-deletion.test.ts` proves subtree deletion (count and
completeness), the staged `deleteAccount()` flow and its abort paths,
and the redirect re-authentication intent lifecycle (resume after
in-app confirmation, cancel, wrong account, expiry, stale
confirmation) against a fake backend; `tests/firestore-sync.test.ts` proves reviews
made during a quota outage are kept locally and land exactly once
after the hourly probe; `tests/quota-banner.test.ts` proves the deck
list shows the quota note only while sync is paused for quota.

Verified live on 2026-12-28 (see Status above): two-session sync, offline
study and reconnection, offline app-shell reload, rules isolation, and
in-app account deletion against real Firestore. Not yet verified live:
Google sign-in, Google account deletion by redirect in the installed
iOS app (#252; implemented and unit-tested, but the round trip needs a
real iPhone), the Firestore SDK's `serverTimestamp` dispersion against
the 5-minute lookback assumption, and real-device behaviour (iOS
eviction, quota handling on a real phone). The in-repo payload-shape
rules bounds are not deployed to the live project yet (#35).
