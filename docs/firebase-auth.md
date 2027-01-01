# Firebase Auth

Sign-in for the app (issue #33, Phase 4 step 2). Firebase Auth gives each
account its own collection on the device; Firestore sync is a separate step
(issue #34) and is not part of this document.

## Status

The app is configured with the Firebase project for this app
(`flashcards-ab977`, Spark / no-cost plan, no billing): Auth is verified
live (issue #33) and the deployed app offers sign-in. The config is supplied
as `VITE_FIREBASE_*` build-time environment variables via GitHub Actions
secrets (below). Do not commit config values to the repo.

## Creating the Firebase project (done 2026-12-11; kept as a record for forks)

1. In the [Firebase console](https://console.firebase.google.com/), create a
   new project (Spark / no-cost plan; do **not** enable billing — Blaze is
   out of scope and Storage stays unused).
2. Enable Auth providers: **Email/Password** and **Google**.
3. Register a Web app in the project and copy its config values.
4. Supply them as build-time environment variables (see below). Do not
   commit them to the repo.

Do not reuse another app's Firebase project (for example the RSS Reader's):
its Auth users and Firestore rules belong to that app.

## Configuration

The app reads these Vite variables at build time:

| Variable | Required | Value |
|---|---|---|
| `VITE_FIREBASE_API_KEY` | yes | Web app `apiKey` |
| `VITE_FIREBASE_AUTH_DOMAIN` | yes | Web app `authDomain` |
| `VITE_FIREBASE_PROJECT_ID` | yes | Web app `projectId` |
| `VITE_FIREBASE_APP_ID` | yes | Web app `appId` |
| `VITE_FIREBASE_STORAGE_BUCKET` | no | Web app `storageBucket` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | no | Web app `messagingSenderId` |

For local development, put them in a gitignored `.env` file at the repo
root. For the GitHub Pages deploy, set them as GitHub Actions secrets and
pass them as environment variables to the build step. When any required
variable is missing the app reports itself unconfigured and runs local-only;
no Firebase code is loaded in that mode.

These values are public client identifiers, not secrets. The project's
security rests on Auth and (from issue #35) Firestore rules, not on hiding
the config.

## How accounts work

- **Sign-in methods:** email/password (sign-in and account creation) and
  Google. Google uses the redirect flow, not a popup, because popups are
  unreliable in an installed iOS PWA. Settings → Account shows which
  methods the signed-in account has and can add the other one (issue
  #280): a password account adds Google (`linkWithPopup`, or
  `linkWithRedirect` in the installed iOS app and when a popup is
  blocked), and a Google account adds a password for its own email
  address (`linkWithCredential`). Every add or remove re-authenticates
  first — with the current password, or with Google where Google is
  the method being kept — and removal is only offered when both
  methods are present, so the last way in can never be removed. The
  uid never changes, so both methods open the same collection. A
  method that already belongs to a different account
  (`auth/credential-already-in-use`) is refused with nothing changed:
  accounts are never merged automatically, because each has its own
  collection. Where Google confirmation crosses a redirect, a
  short-lived pending intent (account uid, action, timestamps, no
  credentials) bridges the round trip, as with deletion; adding a
  password asks for it again on return rather than storing it.
  Removing the password must prove Google, the method that remains:
  the intent also carries the account's auth time from before the
  redirect, and the removal only resumes when Firebase reports the
  redirect re-authenticated the account or the ID token shows a
  Google sign-in (`sign_in_provider`) newer than that baseline. A
  recent password sign-in after abandoning the redirect does not
  resume it.
- **Password reset:** "Forgot password?" on the sign-in screen sends
  Firebase's reset email (`sendPasswordResetEmail`, issue #276) for the
  entered address; the emailed link lands on Firebase's hosted reset
  page, using the project's default template and action URL, and the
  user signs in here with the new password. The confirmation wording is
  neutral — the same whether or not an account exists for the address —
  so the flow does not reveal which addresses have accounts. Google
  sign-in users have no password to reset; the reset screen points them
  back to Continue with Google. Switching between sign-in,
  create-account, and reset modes moves keyboard focus to the email
  field, since the button that triggered the switch unmounts and would
  otherwise drop focus to the page body (issue #288).
- **Password change:** Settings → Account → Change password (issue
  #277) changes the password while signed in. It asks for the current
  password first and re-authenticates with it
  (`reauthenticateWithCredential`, the same pattern as account
  deletion) before `updatePassword`, so a wrong current password
  changes nothing. The new password follows the same rule as sign-up
  (at least 6 characters) and must be typed twice. The device stays
  signed in; other devices' refresh tokens are invalidated by the
  change, so they sign in again with the new password when their
  session next refreshes. That is not instant: an already-issued ID
  token can remain valid until it expires (Firebase ID tokens last
  about an hour), and Settings says so rather than promising an
  immediate sign-out elsewhere. Google-only
  accounts have no password to change: Settings offers Add a password
  instead (sign-in methods, above), never a change flow that would
  silently add one.
- **Email change:** Settings → Account → Change email (issue #278)
  starts an email-address change for password-provider accounts. It
  asks for the current password and re-authenticates with it before
  `verifyBeforeUpdateEmail`, so a wrong current password sends
  nothing. Firebase emails a verification link to the new address
  (its hosted page, default template, as with password reset) and
  the account email changes only when that link is opened; until
  then the old address remains the sign-in address, and the
  known-accounts list keeps showing it. The uid never changes, so
  the local database and synced data are unaffected, and the
  password stays the same. `updateEmail` is not used: with email
  enumeration protection enabled (the default for current Firebase
  projects) Firebase rejects it. That protection also means a new
  address that already belongs to another account produces no error
  and no verification email, so the confirmation wording is
  conditional ("If … can be used for this account, a verification
  email is on its way") rather than a promise. Once verification
  completes, the new address reaches the app on the next sign-in,
  reload, or auth-state event, and the known-accounts list updates
  to it. Google-only accounts' address is owned by Google: Settings
  says so and points to the Google account instead of offering the
  flow.
- **Per-account storage:** each account gets its own IndexedDB database,
  `anki-web-{sha256(uid)[:16]}`. The raw UID never appears in storage
  metadata. Two accounts on one device keep fully separate collections.
- **Sign-out:** stops any in-flight sync, flushes pending writes, drops the
  in-memory collection, and closes the account database before showing the
  sign-in screen. The signed-out account's data stays in its database and
  is re-opened on the next sign-in. If the flush fails, sign-out aborts
  rather than discarding unflushed changes. Sign-out is this-device-only
  (issue #279): the Firebase client SDK cannot list or revoke other
  devices' sessions, and doing so would need the Admin SDK on a server,
  which this project deliberately does not run. The chosen posture is
  to state that limit in Settings → Account instead of offering a
  "sign out everywhere" control the app cannot honour. For password
  accounts the practical revocation path is changing the password
  (above); Google-only accounts have no equivalent in-app lever and
  must sign out on each device. A true session manager stays out of
  scope unless a backend is ever adopted.
- **Local-only mode:** "Continue without an account" uses the legacy
  `anki-web` database, exactly as before Auth existed. The choice is
  remembered on the device (in `anki-web-meta`): a guest relaunches
  straight into their decks instead of the sign-in screen (#341), and
  a local collection with real content from before the choice existed
  is adopted the same way. Signing in, signing out, or asking for the
  sign-in screen from Settings records the opposite choice, so those
  devices relaunch to the sign-in screen; a genuinely new device
  (empty local database) also starts there, with first-run onboarding
  after continuing without an account.
- **Known accounts:** the device remembers which accounts have signed in
  (email + UID, in the device-level `anki-web-meta` database) so the
  sign-in screen can offer them for quick re-entry.

## What happens to the pre-auth local collection

On the **first** sign-in on a device, the rows in the legacy `anki-web`
database are copied into the new account's database, once. The legacy
database is left untouched as a backup and is never deleted by sign-in or
sign-out.

After that first sign-in, local-only mode is a separate collection: decks
added while signed out stay in the legacy database and do not move into
any account. The first account to sign in claims the pre-auth collection,
even if it was empty at the time. Export a backup before signing in if the
local collection matters to you.

## Deleting your account

Settings → Account → Delete account permanently deletes the account:
the Firestore subtree (all nine collections), the Firebase Auth user,
and this device's copy of the collection, in that order. Details and
the abort behaviour are in `docs/firebase-sync.md` ("Account
deletion"). Two things to know before tapping it:

- Firebase requires a recent sign-in to delete a user, so deletion
  re-authenticates first and nothing is deleted until that succeeds:
  password accounts re-enter their password, Google accounts confirm
  with Google. Google confirmation uses a popup where popups work; in
  the installed iOS app, and whenever a popup is blocked or
  unavailable, it uses a redirect instead — the app leaves for Google
  and, on return, asks once more before deleting anything. It never
  deletes silently on return. Cancelling at Google or at that final
  confirmation, confirming as a different account, or taking too long
  (the pending deletion expires after 15 minutes, and the Google
  confirmation must still be recent when deletion starts) all leave
  the account untouched, with a message saying so. To bridge the
  redirect the app stores a pending-deletion intent locally — the
  account uid and two timestamps, no credentials — and clears it on
  confirmation, cancellation, sign-out, or expiry.
- Export a backup first if the cards matter: deletion is final, and
  the local-only database is not a copy of the account's collection.

Erasing local data in Settings is different: it clears only the
signed-in account's local database on this device and leaves the
account and its synced data alone.

## Pausing new registrations

The Spark quota is shared across all users, so the owner can pause
new registrations when usage nears the daily cap — admission control
only, not full protection (see `docs/firebase-sync.md`,
"Registration pause"). The mechanism is console-side: in
Authentication → Sign-in method, turn off the Email/Password provider
(and Google, if needed). Firebase has no sign-up-only switch, so
turning a provider off blocks sign-ins with that method too; say so
to users rather than pretending otherwise. Re-enable the provider
once usage has reset.

## What Auth does not do by itself

- Sync between devices is the Firestore transport (issue #34), described
  in `docs/firebase-sync.md`; Auth only establishes who the account is
  and which local database it opens.
- Auth alone does not protect server data. The access boundary is the
  Firestore security rules (`firestore.rules`, issue #35), which are
  deployed for this app's project and tested against the emulator; a
  fork must deploy them to its own project before inviting users (see
  `docs/firebase-sync.md`, "Security rules" and
  `docs/self-hosting.md`).
- The device identifier used for review-event ordering lives in each
  account's database rather than the device-level store, so two accounts on
  one device have distinct device identities. That is harmless for event
  ordering (events never cross accounts) and is recorded here rather than
  silently assumed.

## Testing

`tests/auth-accounts.test.ts` covers the account lifecycle with a fake
provider (two accounts keep separate collections, sign-out teardown,
legacy migration, per-account wipe, failed-flush abort, local-only mode)
and the mid-sync sign-out discard in `SyncClient`. `tests/device-meta.test.ts`
covers the device-level store, and `tests/auth-screen.test.ts` covers the
sign-in form's validation, the password-reset mode (#276: prefill,
neutral confirmation, failure states), and focus moving to the email
field on mode switches (#288); `tests/password-reset.test.ts`
covers the provider's call into the Firebase SDK with the SDK mocked.
`tests/password-change.test.ts` covers the signed-in password change
(#277: re-authenticate then update, wrong-current abort, Google-only
refusal, provider SDK call with the SDK mocked) and
`tests/password-change-ui.test.ts` covers the Settings row and dialog
(password vs Google-only accounts, in-place validation and errors,
success confirmation). `tests/sign-in-methods.test.ts` covers linking and unlinking (#280:
re-authenticate first, last-method guard, credential-already-in-use
refusal, popup-blocked and installed-iOS redirect paths with the
pending intent, provider SDK calls with the SDK mocked) and
`tests/sign-in-methods-ui.test.ts` covers the Settings rows, dialogs,
and return-from-Google prompt. `tests/sign-out-scope-ui.test.ts` covers the
sign-out scope wording (#279: password, Google-only, both-provider,
unknown-provider, and guest states, and no "sign out everywhere"
control). `tests/email-change.test.ts` covers the
signed-in email change (#278: re-authenticate then verify, the old
address standing in the snapshot and known-accounts list until
verification, the verified address updating both without reopening
the collection, Google-only refusal, provider SDK call with the SDK
mocked) and `tests/email-change-ui.test.ts` covers its Settings row
and dialog (password vs Google-only accounts, in-place validation
and errors, the conditional pending-verification confirmation).
`tests/account-deletion.test.ts` covers the deletion flow end to end with a fake auth provider and a fake Firestore
backend (re-authentication first, subtree deletion, Auth user deletion,
local database deletion, known-account removal, the abort paths, and
the Google redirect intent lifecycle: resume only after in-app
confirmation, cancel, wrong account, and expiry). Live sign-in against
the app's Firebase project is verified (see Status above); Google
sign-in, the installed-iOS redirect deletion round trip (#252), and
live linking with throwaway accounts (password account adds Google,
Google account adds a password, both reaching the same collection)
still need live verification.
