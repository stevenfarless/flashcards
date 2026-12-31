# Privacy

This page describes what the deployed Flashcards app
(https://stevenfarless.github.io/flashcards/) stores and where. It is a
plain-language description of how the app currently works, based on the
code in this repository. The deployed copy is operated by Steven Farless
as a free, open-source app; the app itself carries a summary of this page
under "Who runs this and where your data lives" on the sign-in screen and
in Settings. A self-hosted copy is run by whoever deploys it,
with their own hosting and, if they enable it, their own Firebase project;
see [self-hosting](self-hosting.md).

Effective December 29, 2026.

## The short version

- You can use the app without an account. Signed out, your collection is
  stored in your browser on your device and is not sent to a server.
- Signing in is optional. It syncs your decks, notes, cards, review
  history, and settings between devices through Google Firebase.
- Images, audio and fonts never sync. They stay on the device that imported
  them, signed in or not.
- The app contains no advertising, analytics, or tracking code.

## Using the app without an account

Choosing "Continue without an account" (local-only mode) keeps everything
on the device. The collection — decks, notes, note types, cards, review
history, settings, and imported images, audio and fonts — is stored in the
browser's IndexedDB database for this site. Studying, importing, and
exporting all work from that local copy, including offline once the app
has loaded.

Two ordinary web caveats apply even signed out:

- The app itself is served by GitHub Pages, so loading it makes the usual
  web requests to GitHub's servers, which see the standard request
  information any website receives (such as your IP address and browser).
  Your collection is not part of those requests.
- Card content can reference remote images or audio, and the app has
  links to outside sites (for example the starter-deck listings on
  AnkiWeb). Loading a card with remote media, or following a link,
  contacts that outside server, which then sees the usual request
  information. Decks you import are content you chose; the app does not
  add remote references of its own.

Local data lasts only as long as the browser keeps it. Clearing website
data, uninstalling the installed app, or losing the device can remove the
only copy. Export a backup and keep it somewhere else; see
[iOS Safari storage and backups](ios-storage.md) for the iPhone specifics.

## Signing in and sync

Sign-in uses Firebase Authentication, with email and password or with
Google. Firebase handles the credential check: for email sign-in your
email address and password go to Firebase; for Google sign-in you
authenticate with Google and the app receives your account identity
(a user ID and email address). The app never sees your Google password.
Changing your account email address in Settings asks Firebase to send
a verification link to the new address; the address changes only when
you open that link, and until then the old address remains your
account email.

When you are signed in, the app syncs collection data to Cloud Firestore
in the app's Firebase project, under your account's own subtree, so a
second device signed in to the same account sees the same collection.
What syncs:

- decks and deck option presets;
- notes (their fields and tags) and note types;
- cards and their scheduling state;
- review and manual-change events, from which review history is derived;
- app settings;
- deletion records (tombstones) and derived daily counters, which exist
  so deletions and daily limits converge across devices.

What does not sync: images, audio and fonts. Media files stay in IndexedDB on
the device that imported them, and Firebase Storage is not used. A deck
studied on a second device shows its text there; its pictures and sounds
appear only on devices where the media was imported (or restored from a
backup that includes media).

Each account also keeps a separate collection on the device, in its own
IndexedDB database, so two accounts on one device do not mix. The device
remembers the accounts that have signed in on it (email address, user ID,
and last sign-in time, for up to five accounts) so the sign-in screen can
offer them for quick re-entry. Signing out leaves that account's local
copy on the device, ready for the next sign-in; it does not delete it.

Signing out signs out this device only. The app has no "sign out
everywhere" control and cannot list or revoke sessions on other devices:
that would need a server component, which this app deliberately does not
run. If you sign in with a password, changing your password in Settings
is the way to sign out other devices. You stay signed in on the device
where you change it; other devices are not signed out instantly, but
they will need to sign in again with the new password when their session
next refreshes. If you sign in with Google, there is no equivalent
in-app control, so sign out on each device you want to remove.

The local copy remains the source of truth: reviews are recorded on the
device first and sync when a connection is available. Details are in
[firebase-sync.md](firebase-sync.md) and
[firebase-auth.md](firebase-auth.md).

## Services involved

- **GitHub Pages** serves the app's static files.
- **Google Firebase** (Authentication and Cloud Firestore) provides
  sign-in and sync for signed-in accounts. Google processes the account
  and synced data described above as the operator of those services,
  under Google's own terms for Firebase.

No other service receives your collection. The app's Content Security
Policy limits network connections from the page to the app's own origin
and Firebase's authentication and Firestore endpoints (remote images and
audio referenced by card content are the exception noted above).

## Advertising, analytics, and tracking

The app includes no advertising, no analytics, and no tracking or
telemetry code, and no third-party scripts. Your collection and review
history are used to run the app for you — scheduling, statistics, and
sync — and for nothing else in the code.

## Exporting your data

You can take your data out at any time, signed in or not, from
Settings → Import / export / backup:

- a full JSON backup of the collection, including review history and
  media;
- the full collection as an Anki `.colpkg`, or one deck as an `.apkg`,
  including scheduling, review history, and media;
- all notes as tab-separated text.

An export is a file on your device. Where you then store or send it is
up to you, and it contains your card content, so treat it accordingly.

## Deleting your data

There are two different actions in Settings, and they do different
things:

- **Erase local data** clears the current collection from this browser
  only. If you are signed in, your account and its synced data remain,
  and the collection downloads again on the next sync. Signed out, erasing
  removes the only copy unless you exported a backup first.
- **Delete account** (Settings → Account) permanently deletes the
  account: first the synced data in Firestore, then the Firebase Auth
  user, then this device's local copy of the collection, and it removes
  the account from the device's remembered-accounts list. Firebase
  requires a recent sign-in for this, so you confirm it's you first —
  with your password, or with Google (by redirect in the installed iOS
  app) — and nothing is deleted until that succeeds and, after a
  redirect, you confirm once more in the app. While that confirmation
  is pending, the app stores a short-lived note on this device (the
  account identifier and two timestamps, no credentials) so it can
  pick the deletion up when you return from Google; it is cleared when
  you confirm, cancel, sign out, or after 15 minutes. Adding or
  removing a sign-in method in Settings (for example adding Google to
  a password account) uses the same kind of short-lived note — account
  identifier, the action, and timestamps, never a password — when
  Google confirmation happens by redirect. Export a backup
  first if you want to keep your cards — deletion is final.

Account deletion covers the server copy and the device you run it on.
Copies elsewhere are not deleted by it: the local copy on another device
or browser, a local-only collection on the same device, and any backups
you exported remain until you delete them yourself.

Synced data otherwise stays in Firestore until you delete the account or
delete the underlying decks, notes, and cards (deletions sync as
tombstone records so other devices converge; see
[firebase-sync.md](firebase-sync.md)).

## Contact

Questions about this page or how the app handles data: if you have a
GitHub account, please
[open an issue](https://github.com/stevenfarless/flashcards/issues) in
the repository, where the answer stays visible for the next person with
the same question. For anything involving your own account or data, or
if you do not use GitHub, email
[matter-ember-water@duck.com](mailto:matter-ember-water@duck.com)
instead, so account details stay private.

## Changes to this page

This page lives in the app's repository, so changes to it are visible in
the repository history alongside the code changes they describe. If the
app's data handling changes, this page should change with it; where the
two disagree, the code is what actually happens.
