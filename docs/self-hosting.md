# Self-hosting and forking

Flashcards is a static Progressive Web App with optional account sync.
You can run your own copy from any static host; sync is the only part
that needs a backend, and it uses a Firebase project that you own. This
page covers deploying a fork. For what the app does and its feature set,
see the [README](../README.md); for how the deployed copy handles data,
see [privacy](privacy.md).

## Scope and maintenance posture

This is an independent, open-source fork of an Anki-compatible
flashcard app. It is not affiliated with or endorsed by Ankitects, and
it does not sync with AnkiWeb. Its priorities are Anki package
compatibility, accurate FSRS/SM-2 scheduling, local-first data
ownership, and a first-class experience on both phone and desktop.

Deliberate limits of the design, which a fork inherits unless it changes
them:

- Accounts are optional. Signed out, the app is fully usable from
  IndexedDB on the device.
- Sync covers text and data only. Images, audio and fonts stay on the device
  that imported them; there is no cloud media storage.
- The Firebase project runs on the Spark (no-cost) plan with no billing
  attached, and Firebase Storage is unused. The free quota is shared
  across all signed-in users, so a busy deployment can hit the daily cap
  and sync pauses until it resets; local study is unaffected. See
  [firebase-sync.md](firebase-sync.md) ("Backoff and quota" and
  "Registration pause").
- There is no server deck-content source and no second sync transport.
  The upstream Cloudflare Worker and its D1 deck-content database were
  never deployed by this fork and were removed (#38); deck content
  arrives by import or local creation, and signed-in sync is Firestore
  only.

The project is maintained in the open through GitHub issues and the
project board linked from the README. There is no hosted-service
guarantee behind the public deployment: it is a free app on free quotas,
and signing in there is a convenience, not a backup service. Keep your
own exported backups. If you deploy a fork for other people, you are
their operator — your hosting, your Firebase project, and your privacy
description (start from [privacy.md](privacy.md) and adjust it to your
setup).

Licensing: this project's original contributions are GPL-3.0-only;
portions retained from the MIT-licensed upstream remain under that
license. See `LICENSE`, `LICENSE-MIT`, and `THIRD_PARTY_NOTICES.md` in
the repository root, and keep the notices intact in a fork.

## Running it locally

```bash
npm install
npm run dev        # http://localhost:5173
npm test
npm run typecheck
npm run build      # outputs dist/
npm run preview    # serve the production build locally
```

CI uses Node 22 (the Firestore rules tests use Node 24 and Java; see
`.github/workflows/ci.yml`). Without Firebase configuration the app runs
local-only, which is enough to evaluate everything except sign-in and
sync.

## Deploying the static app

`npm run build` produces `dist/`, a self-contained static site (HTML,
JS/CSS bundles, service worker, icons, license notices). Serve it over
HTTPS — the service worker and IndexedDB-backed install experience need
a secure context — from any static host.

### GitHub Pages

This is how the public copy is deployed, and the workflows are in the
repo:

1. Fork the repository.
2. In the fork, enable GitHub Actions if prompted, then set
   Settings → Pages → Source to **GitHub Actions**.
3. Push to `main`. The `Deploy to GitHub Pages` workflow
   (`.github/workflows/pages.yml`) builds and publishes `dist/`; the
   `CI` workflow runs the audit, license check, typecheck, tests, build,
   and Firestore rules tests.

One path detail: under GitHub Actions the Vite `base` is `/flashcards/`
(`vite.config.ts`), matching this repository's project Pages path. If
your fork's repository name or hosting path differs, change that base to
your path, or assets and the service worker will resolve under the wrong
prefix. Local and non-Actions builds use `/`.

### Other static hosts

Build, then publish `dist/`. A non-Actions build uses base `/`, which
suits a domain root; to serve from a subpath instead, set `base` in
`vite.config.ts` to that subpath before building. No server-side code, rewrites, or headers
are required; the app carries its Content Security Policy in a meta tag
because GitHub Pages cannot set headers. If your host can set headers,
you may also send the same policy as a header, but keep the two in sync.

## Optional: sign-in and sync with your own Firebase project

Skip this section for a local-only deployment. To offer accounts:

1. Create your own Firebase project on the Spark plan. Do not enable
   billing, and do not reuse another app's project — its users and rules
   belong to that app. Enable the Email/Password and Google sign-in
   providers, register a Web app, and add your hosting domain to the
   Auth authorized domains. Full record:
   [firebase-auth.md](firebase-auth.md).
2. Supply the Web app config as build-time environment variables
   (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
   `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, and optionally
   `VITE_FIREBASE_STORAGE_BUCKET` and
   `VITE_FIREBASE_MESSAGING_SENDER_ID`). Locally that is a gitignored
   `.env`; on GitHub Pages, set them as Actions secrets — the deploy
   workflow already passes them to the build. If any required variable
   is missing, the build runs local-only and loads no Firebase code.
   These values are public client identifiers, not secrets; access
   control rests on Auth and the Firestore rules, not on hiding them.
3. Deploy the security rules and indexes from the repository root
   before inviting users:

   ```bash
   firebase deploy --only firestore:rules --project <your-project-id>
   firebase deploy --only firestore:indexes --project <your-project-id>
   ```

   The rules are the access boundary: everything lives under
   `users/{uid}/` and only that signed-in user can read or write it.
   Without the deployed rules there is no boundary, and without the
   composite index the sync gap-fill query fails. See
   [firebase-sync.md](firebase-sync.md) ("Security rules").

Then verify your deployment end to end before relying on it: load the
site, use it signed out, create an account, import a deck, study, sign
in on a second browser or device and confirm the collection arrives
(text and scheduling; media stays behind by design), export a backup,
and delete a throwaway account. Watch Firestore usage in the Firebase
console once real users arrive, and know the registration-pause
procedure in [firebase-sync.md](firebase-sync.md) before you need it.

## Data model

On the device, each collection is an IndexedDB database (one per signed-in
account, plus a separate local-only database) with stores for cards,
notes, note types, decks, deck option presets (configs), review history
(revlog), media blobs, metadata, and the append-only review/manual event
log. IndexedDB is the source of truth; the app works fully offline from
it.

In Firestore, a signed-in user's data lives under `users/{uid}/` as
collections of events, cards, notes, note types, decks, configs, a
settings singleton, tombstones, and derived daily counters. The exact
layout, document IDs, and field rules are in
[firebase-sync.md](firebase-sync.md) ("Layout"); the account and
per-device storage model is in [firebase-auth.md](firebase-auth.md)
("How accounts work"). Import/export formats (`.apkg`, `.colpkg`, JSON
backup, CSV/TSV) are listed in the README.

## Sync semantics, in brief

- **Local-first with a durable outbox.** Every review and edit is
  recorded locally first; sync pushes from the outbox and only
  acknowledged events leave it, so retries and quota outages delay sync
  without losing or duplicating reviews.
- **Append-only events, deterministic replay.** Reviews and manual
  changes are events ordered by Lamport timestamp. A device receiving
  events replays them through the scheduler to derive card state, so two
  devices that studied offline converge to the same state and review
  history regardless of delivery order.
- **Records merge conservatively.** Notes merge per field against the
  last synced base; same-field edits on both sides are recorded as
  conflicts (there is no resolution UI yet). Other records order by
  revision, never by wall clock. Deletions propagate as tombstones and
  do not resurrect.
- **Counters are derived.** Daily new/review counts are recomputed from
  the event log, not trusted from a stored total.
- **Quota is shared and finite.** On Spark, exhausting the daily quota
  pauses sync for everyone until reset; the app says so in the deck
  list and keeps working locally.

The full behaviour — push/pull order, cursors, gap handling, backoff,
conflicts, account deletion, and what is verified by tests — is in
[firebase-sync.md](firebase-sync.md). Read it before changing sync code;
the invariants there (event identity, ordering, idempotent retry,
per-user isolation) are load-bearing.
