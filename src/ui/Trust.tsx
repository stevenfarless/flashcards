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
          <p>Who runs this, where your cards live, and how you take them with you.</p>
        </div>

        <section>
          <h3>Who runs this</h3>
          <p>
            Flashcards is run by <strong>Steven Farless</strong> as a free, open-source app. There is no company
            behind it and no paid plan: the app is served by GitHub Pages, and optional sign-in and sync run on a
            Firebase project on Google&rsquo;s free tier, with no billing attached. The code is public — the
            project&rsquo;s own code under GPL-3.0-only, retained upstream portions under MIT — so anyone can read
            exactly what it does, or run their own copy.
          </p>
          <p>
            It is an independent project, not affiliated with or endorsed by Ankitects, and it does not sync with
            AnkiWeb.
          </p>
          <p>
            Questions about your account or data: email{' '}
            <a href="mailto:matter-ember-water@duck.com">matter-ember-water@duck.com</a>. General questions are
            better as a{' '}
            <a href={`${REPO}/issues`} target="_blank" rel="noopener">
              GitHub issue
            </a>
            , where the answer stays visible for the next person.
          </p>
        </section>

        <section>
          <h3>Where your data lives</h3>
          <p>
            <strong>On this device, always.</strong> Your collection — decks, notes, note types, cards, review
            history, settings, and imported images, audio and fonts — is stored in your browser&rsquo;s IndexedDB
            database for this site. That local copy is the source of truth: studying, importing and exporting all
            work from it, offline included.
          </p>
          <p>
            <strong>Without an account, that is the only copy.</strong> Choosing &ldquo;Continue without an
            account&rdquo; keeps everything on the device; your collection is not sent to a server. (Loading the app
            itself makes the usual web requests to GitHub Pages, and a card that references remote images or audio
            contacts that outside server — see the{' '}
            <a href={`${REPO}/blob/main/docs/privacy.md`} target="_blank" rel="noopener">
              full privacy description
            </a>
            .)
          </p>
          <p>
            <strong>Signing in adds a synced copy.</strong> Sign-in uses Firebase Authentication (email and password,
            or Google — the app never sees your Google password). While signed in, your decks, notes, cards,
            scheduling state, review history and settings sync to Cloud Firestore under your own account, so a
            second device sees the same collection.
          </p>
          <p>
            <strong>Images, audio and fonts never sync.</strong> They stay on the device that imported them, signed
            in or not. A second device shows the text of your cards; their pictures and sounds appear only where
            the media was imported, or restored from a backup that includes it.
          </p>
        </section>

        <section>
          <h3>What is never collected</h3>
          <p>
            The app contains no advertising, no analytics, and no tracking or telemetry code, and no third-party
            scripts. Your collection and review history are used to run the app for you — scheduling, statistics,
            and, if you sign in, sync — and for nothing else. No other service receives your collection: the only
            services involved are GitHub Pages (serving the app) and, for signed-in accounts, Google Firebase
            (sign-in and sync).
          </p>
        </section>

        <section>
          <h3>Export everything and leave</h3>
          <p>
            You can take your data out at any time, signed in or not, and none of it needs the sync service or an
            account:
          </p>
          <ul>
            <li>
              <strong>Full JSON backup</strong> — everything, including review history and media. Restore it by
              importing it back into this app. This is the one to keep.
            </li>
            <li>
              <strong>Anki package</strong> — the full collection as a <code>.colpkg</code>, or one deck as an{' '}
              <code>.apkg</code>, including scheduling, review history and media, for Anki or another compatible
              app.
            </li>
            <li>
              <strong>All notes as tab-separated text</strong> — plain text you can open anywhere.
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
              To export, sign in or continue without an account, then open Settings → Import / export / backup (or
              &ldquo;Back up now&rdquo; under &ldquo;Your data&rdquo;). Keep the exported file somewhere other than
              this device: a local-only collection lasts only as long as the browser keeps it.
            </p>
          )}
        </section>

        <section>
          <h3>Deleting your data</h3>
          <p>There are two different actions in Settings, and they do different things:</p>
          <ul>
            <li>
              <strong>Erase local data</strong> clears the collection from this browser only. Signed in, your
              account and synced data remain and download again on the next sync. Signed out, it removes the only
              copy unless you exported a backup first.
            </li>
            <li>
              <strong>Delete account</strong> (Settings → Account) permanently deletes the account, its synced data
              on the server, and this device&rsquo;s copy of the collection. Export a backup first if you want to
              keep your cards — deletion is final. Copies elsewhere (another device, a local-only collection, your
              exported backups) are not deleted by it; those are yours to remove.
            </li>
          </ul>
          <p>
            Synced data otherwise stays until you delete the account or the underlying decks, notes and cards.
            Signing out leaves the account&rsquo;s local copy on the device, ready for the next sign-in; it does
            not delete it.
          </p>
        </section>

        <section>
          <h3>If the hosted sync ever ends</h3>
          <p>
            Sync is a convenience, not a backup service, and there is no hosted-service guarantee behind this free
            deployment — the free Firebase quota is shared across all signed-in users, so a busy day can pause
            sync until it resets. Local study is unaffected when that happens.
          </p>
          <p>
            If the hosted sync were ever switched off, it would not delete your collection: the copy on your
            device is the source of truth, and studying and exporting do not need the sync service. You could
            export everything and carry on without an account, move to Anki with a <code>.colpkg</code>, or run
            your own copy (below). What would be lost is only the convenience of devices staying in step. That is
            also why keeping your own exported backup matters, account or not.
          </p>
        </section>

        <section>
          <h3>Run your own copy</h3>
          <p>
            The escape hatch is real, not theoretical: the app is a static site that runs from any static host,
            fully usable signed out, and sync is optional — if you want accounts, you point it at your own
            Firebase project. The{' '}
            <a href={`${REPO}/blob/main/docs/self-hosting.md`} target="_blank" rel="noopener">
              self-hosting guide
            </a>{' '}
            covers deploying a fork, and the{' '}
            <a href={`${REPO}/blob/main/docs/privacy.md`} target="_blank" rel="noopener">
              privacy description
            </a>{' '}
            covers the details behind this page. If you deploy a copy for other people, you are their operator.
          </p>
        </section>
      </div>
    </div>
  );
}
