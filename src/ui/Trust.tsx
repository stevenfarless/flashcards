/**
 * Trust surface (issue #317): who runs this app, where data lives, what
 * is never collected, how to export everything and leave, and what
 * happens if the hosted sync ever ends. Linked from the sign-in screen
 * and from Settings, and reachable signed out — a cautious user should
 * be able to answer where their data is and how they get it back
 * before creating an account, without reading source code.
 *
 * Every claim here is a plain-language summary of docs/privacy.md and
 * docs/self-hosting.md, which describe the code as shipped. Keep the
 * three in step: if data handling changes, this page changes with it.
 * Deliberately no commitments the operator has not made — no shutdown
 * notice period, no availability guarantee. The shutdown section says
 * only what the architecture makes true: the local copy is the source
 * of truth, and export does not need the sync service.
 */
import { NavBar } from './components';
import { useSession } from './state';

const REPO = 'https://github.com/stevenfarless/flashcards';

export function TrustScreen() {
  const snap = useSession();
  const inCollection = snap.status === 'local' || snap.status === 'signed-in';
  return (
    <div class="screen">
      <NavBar title="Your data" backTo={inCollection ? 'settings' : ''} add={false} />
      <div class="content trust">
        <div class="trust-head">
          <h2>Your data, in plain terms</h2>
          <p>Who runs this and where your cards live.</p>
        </div>

        <section>
          <h3>Who runs this</h3>
          <p>
            Flashcards is free and open source. One person runs it. There is no company or paid plan. GitHub
            Pages serves the app. Sign-in and sync are optional. They use Firebase on Google&rsquo;s free
            tier, with no billing.
          </p>
          <p>
            The code is public: GPL-3.0-only for this project, MIT for retained upstream parts. Anyone can
            read it or run their own copy. It is not affiliated with or endorsed by Ankitects and does not sync with
            AnkiWeb.
          </p>
          <p>
            Account or data questions? Email{' '}
            <a href="mailto:matter-ember-water@duck.com">matter-ember-water@duck.com</a>. General questions
            belong in a{' '}
            <a href={`${REPO}/issues`} target="_blank" rel="noopener">
              GitHub issue
            </a>
            , where answers stay visible.
          </p>
        </section>

        <section>
          <h3>Where your data lives</h3>
          <p>
            Your collection lives on this device, in IndexedDB for this site. It holds decks, notes, note
            types, cards, review history, settings, and imported images, audio and fonts. This copy is the
            source of truth. Study, import, and export work offline.
          </p>
          <p>
            Without an account, this is the only copy. Your collection is not sent to a server. Loading the app makes
            normal requests to GitHub Pages. Cards with remote media contact that server. See the{' '}
            <a href={`${REPO}/blob/main/docs/privacy.md`} target="_blank" rel="noopener">
              full privacy description
            </a>
            .
          </p>
          <p>
            Signing in adds a synced copy in Cloud Firestore under your account: decks, notes, cards,
            scheduling state, review history, and settings. Sign-in uses Firebase Authentication, by email
            and password or Google. The app never sees your Google password. A second device sees the same
            collection.
          </p>
          <p>
            Images, audio and fonts never sync, signed in or not. They stay on the importing device. Other
            devices show card text only. Media appears where it was imported, or where a backup including it
            was restored.
          </p>
        </section>

        <section>
          <h3>What is never collected</h3>
          <p>
            No ads, analytics, tracking, telemetry, or third-party scripts. Your data is used only to run
            the app: scheduling, statistics, and sync if you sign in. Only GitHub Pages (hosting) and Google
            Firebase (sign-in and sync) are involved. No other service receives your collection.
          </p>
        </section>

        <section>
          <h3>Export everything and leave</h3>
          <p>Export any time, with or without an account. Export does not need sync.</p>
          <ul>
            <li>
              <strong>Full JSON backup</strong>: everything, including history and media. Import it back to
              restore. Keep this one.
            </li>
            <li>
              <strong>Anki package</strong>: the full collection (<code>.colpkg</code>) or one deck (
              <code>.apkg</code>), with scheduling, history, and media, for Anki or compatible apps.
            </li>
            <li>
              <strong>All notes as tab-separated text</strong>: plain text, opens anywhere.
            </li>
          </ul>
          {inCollection ? (
            <p>
              <a class="btn primary" href="#/import">
                Export everything
              </a>{' '}
              <span class="trust-note">
                Or in Settings, under &ldquo;Your data&rdquo;, choose &ldquo;Back up now&rdquo;.
              </span>
            </p>
          ) : (
            <p>
              To export, sign in or choose Get started, then open Settings → Import / export / backup, or
              &ldquo;Back up now&rdquo; under &ldquo;Your data&rdquo;. Keep the file off this device. A
              local-only collection lasts only as long as the browser keeps it.
            </p>
          )}
        </section>

        <section>
          <h3>Deleting your data</h3>
          <p>Settings has two different actions.</p>
          <ul>
            <li>
              <strong>Erase local data</strong> clears this browser&rsquo;s collection only. Signed in, the
              account and synced data remain and download again. Signed out, it removes the only copy, so
              export first if you want to keep it.
            </li>
            <li>
              <strong>Delete account</strong> (Settings → Account) permanently deletes the account, its
              synced server data, and this device&rsquo;s copy. Export first to keep your cards. Deletion is
              final. Copies on other devices, local-only collections, and exported backups are not deleted.
              Remove those yourself.
            </li>
          </ul>
          <p>
            Otherwise, synced data stays until you delete the account or its decks, notes, and cards. Signing
            out leaves the local copy ready for the next sign-in. It deletes nothing.
          </p>
        </section>

        <section>
          <h3>If the hosted sync ever ends</h3>
          <p>
            Sync is a convenience, not a backup. There is no hosted-service guarantee. The free Firebase
            quota is shared, so a busy day can pause sync until it resets. Local study still works.
          </p>
          <p>
            If hosted sync ended, it would not delete your collection. The device copy is the source of
            truth. Study and export need no sync. You could continue without an account, move to Anki with a{' '}
            <code>.colpkg</code>, or run your own copy below. Only sync between devices would be lost. Keep
            your own backup either way.
          </p>
        </section>

        <section>
          <h3>Run your own copy</h3>
          <p>
            The app is a static site and runs from any static host, fully usable signed out. Sync is optional. For
            accounts, use your own Firebase project. The{' '}
            <a href={`${REPO}/blob/main/docs/self-hosting.md`} target="_blank" rel="noopener">
              self-hosting guide
            </a>{' '}
            covers deploying a fork. The{' '}
            <a href={`${REPO}/blob/main/docs/privacy.md`} target="_blank" rel="noopener">
              privacy description
            </a>{' '}
            has the details. Deploy for other people and you are their operator.
          </p>
        </section>
      </div>
    </div>
  );
}
