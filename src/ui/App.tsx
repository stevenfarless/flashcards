import { useCallback, useEffect, useReducer, useState } from 'preact/hooks';
import { useRoute, useToast, applyTheme, col, navigate, toast, useAddCardSheet, useCol, useSession } from './state';
import { Icon, Sheet, ToastView } from './components';
import { session } from './session';
import { friendlyAuthError } from '../core/auth';
import { passwordError } from '../core/accounts';
import type { PendingLinkAction } from '../core/pendingLink';
import { AuthScreen } from './Auth';
import { DeckList } from './DeckList';
import { DeckDetail } from './DeckDetail';
import { deckColor, totalDue } from './deckUtil';
import type { DeckNode } from '../core/collection';
import { Study } from './Study';
import { Browse, SearchHelp } from './Browse';
import { AddScreen, EditScreen } from './Editor';
import { ImportScreen } from './Import';
import { SettingsScreen, ShortcutsHelp } from './Settings';
import { TrustScreen } from './Trust';
import { DeckOptions, Presets } from './DeckOptions';
import { CustomStudy, FilteredDeckEditor } from './Filtered';
import { NotetypeEditor, NotetypesScreen, TagsScreen } from './Manage';
import { CardInfo } from './CardInfo';
import { Stats } from './Stats';
import { CardSheet } from './sheets';

const TABS = [
  { path: '', icon: 'decks', label: 'Decks' },
  { path: 'browse', icon: 'browse', label: 'Browse' },
  { path: 'stats', icon: 'stats', label: 'Stats' },
  { path: 'settings', icon: 'settings', label: 'Settings' },
];

// Deck colours live in deckUtil now (shared with the deck tiles).

/** Opens Browse and puts the cursor in its search field. */
function focusBrowseSearch() {
  navigate('browse');
  setTimeout(() => document.getElementById('browse-search')?.focus(), 60);
}

function Sidebar({ head, due, roots }: { head: string | undefined; due: number; roots: DeckNode[] }) {
  // The search shortcut is Cmd+K on Mac, Ctrl+K everywhere else.
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
  return (
    <aside class="sidebar" aria-label="Sidebar">
      <div class="side-brand">
        <span class="brand-tile">
          <Icon name="decks" />
        </span>
        <b>Flashcards</b>
      </div>
      <button class="side-search" onClick={focusBrowseSearch}>
        <Icon name="browse" />
        Search cards
        <kbd>{isMac ? '⌘K' : 'Ctrl+K'}</kbd>
      </button>
      <nav class="side-nav" aria-label="Sections">
        {TABS.map((t) => (
          <a
            href={`#/${t.path}`}
            class="side-item"
            aria-current={(head ?? '') === t.path || (head === 'deck' && t.path === '') ? 'page' : undefined}
          >
            <Icon name={t.icon} />
            {t.label}
            {t.path === '' && due > 0 && <span class="side-badge">{due}</span>}
          </a>
        ))}
      </nav>
      {roots.length > 0 && (
        <>
          <div class="side-label">Your decks</div>
          <div class="side-nav">
            {roots.map((n) => {
              const d = n.counts.new + n.counts.learn + n.counts.review;
              return (
                <button class="side-deck" onClick={() => navigate(`deck/${n.deck.id}`)}>
                  <i style={`background:${deckColor(n.deck)}`} />
                  <span>{n.label}</span>
                  {d > 0 && <b>{d}</b>}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div class="side-foot">
        <div class="sync-card">
          <Icon name="check" />
          <div>
            <b>On this device</b>
            {/* The mockup says "Backed up / Last backup today", but the app
                does not track a last-backup time, so the card states only
                what is true: cards live here, back up from Settings. */}
            <span>Your cards live on this device. Back up from Settings.</span>
          </div>
        </div>
      </div>
    </aside>
  );
}

/**
 * Return from a Google redirect re-authentication for account
 * deletion (#252). Google has confirmed who the user is, but nothing
 * has been deleted yet: deletion runs only if the user confirms
 * again here. Cancelling (button, backdrop, or Escape) abandons the
 * pending deletion and deletes nothing.
 */
export function PendingDeletionPrompt(props: { email: string | null }) {
  const [busy, setBusy] = useState(false);
  const cancel = () => {
    if (busy) return;
    session.cancelPendingDeletion();
    toast('Account deletion cancelled. Nothing was deleted.');
  };
  return (
    <Sheet onClose={cancel} title="Finish deleting your account?">
      <div class="dialog-body">
        <p class="muted center" style="margin-top:0;white-space:pre-line">
          {`Google confirmed it's you. Nothing has been deleted yet.\n\nDelete the account${props.email ? ` for ${props.email}` : ''}, its synced data on the server, and this device's copy of your collection? This cannot be undone.`}
        </p>
        <div class="dialog-actions">
          <button class="btn" onClick={cancel} disabled={busy}>
            Cancel
          </button>
          <button
            class="btn danger"
            disabled={busy}
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              try {
                await session.resumePendingDeletion();
                toast('Account deleted');
              } catch (e) {
                toast(friendlyAuthError(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Deleting…' : 'Delete account'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/** Why a pending deletion did not resume; shown once, then dismissed. */
export function DeletionNoticeDialog(props: { message: string }) {
  const dismiss = () => session.clearDeletionNotice();
  return (
    <Sheet onClose={dismiss} title="Deletion not completed">
      <div class="dialog-body">
        <p class="muted center" style="margin-top:0;white-space:pre-line">
          {props.message}
        </p>
        <div class="dialog-actions">
          <button class="btn primary" onClick={dismiss} autoFocus>
            OK
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Return from a Google redirect re-authentication for a sign-in-method
 * change (#280). Google has confirmed who the user is, but nothing has
 * changed yet: adding a password asks for it here (it was never stored
 * across the redirect), and removing the password runs only if the
 * user confirms again. Cancelling abandons the change.
 */
export function PendingLinkPrompt(props: { action: PendingLinkAction; email: string | null }) {
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const adding = props.action === 'add-password';
  const cancel = () => {
    if (busy) return;
    session.cancelPendingLink();
    toast('No change made. Your sign-in methods are unchanged.');
  };
  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (adding) {
      const pwErr = passwordError(next);
      if (pwErr) {
        setError(pwErr);
        return;
      }
      if (next !== confirmNext) {
        setError('The passwords do not match.');
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      await session.resumePendingLink(adding ? next : undefined);
      toast(adding ? 'Password added' : 'Password sign-in removed', undefined, { icon: 'check' });
    } catch (err) {
      // A correctable error (a password Firebase rejects) keeps the
      // prompt and shows here. A terminal error clears the pending
      // change in the session, which unmounts this prompt; the
      // session leaves that reason in linkNotice, so it is shown by
      // the notice dialog instead of disappearing with the prompt.
      setError(friendlyAuthError(err));
      setBusy(false);
    }
  }
  const field = (label: string, value: string, setValue: (v: string) => void, autoFocus = false) => (
    <label class="field">
      <span>{label}</span>
      <input
        type="password"
        autoComplete="new-password"
        value={value}
        disabled={busy}
        autoFocus={autoFocus}
        onInput={(e) => {
          setValue((e.target as HTMLInputElement).value);
          setError(null);
        }}
      />
    </label>
  );
  return (
    <Sheet onClose={cancel} title={adding ? 'Finish adding your password' : 'Finish removing password sign-in?'}>
      <form class="dialog-body" onSubmit={submit}>
        <p class="muted" style="margin-top:0;line-height:1.5">
          {adding
            ? `Google confirmed it's you. Nothing has changed yet. Enter the password you want for ${props.email ?? 'your email address'} to finish — it was not stored while you were away. Afterwards you can sign in with Google or with email and password; both open the same collection.`
            : `Google confirmed it's you. Nothing has changed yet.\n\nRemove password sign-in${props.email ? ` for ${props.email}` : ''}? You will sign in with Google only. Your decks and sync do not change.`}
        </p>
        {adding && field('New password', next, setNext, true)}
        {adding && field('Confirm new password', confirmNext, setConfirmNext)}
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
            {error}
          </p>
        )}
        <div class="dialog-actions">
          <button type="button" class="btn" onClick={cancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" class={adding ? 'btn primary' : 'btn danger'} disabled={busy}>
            {busy
              ? adding
                ? 'Adding…'
                : 'Removing…'
              : adding
                ? 'Add password'
                : 'Remove password sign-in'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** Outcome of a sign-in-method redirect; shown once, then dismissed. */
export function LinkNoticeDialog(props: { message: string }) {
  const dismiss = () => session.clearLinkNotice();
  return (
    <Sheet onClose={dismiss} title="Sign-in methods">
      <div class="dialog-body">
        <p class="muted center" style="margin-top:0;white-space:pre-line">
          {props.message}
        </p>
        <div class="dialog-actions">
          <button class="btn primary" onClick={dismiss} autoFocus>
            OK
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export function App() {
  const route = useRoute();
  const snap = useSession();
  useCol();
  const [toastState, closeToast] = useToast();
  const [addCard, closeAddCard] = useAddCardSheet();
  const [head, a, b] = route.path;
  // While signed out (Firebase configured, no account) the app shows only
  // the sign-in screen: no deck UI, so the previous account's data can
  // never leak into view (issue #33).
  const inCollection = snap.status === 'local' || snap.status === 'signed-in';
  // One deck-tree snapshot per render, shared by the tab/sidebar badge,
  // the sidebar deck rows and the Decks summary (#342). The learning
  // count grows as intraday cards come due, with no collection change
  // to trigger a render, so surfaces that each snapshot at their own
  // moment can disagree on screen at the same time.
  const tree = inCollection ? col.deckTree() : [];
  const due = totalDue(tree);
  const [, refreshCounts] = useReducer((x: number, _: void) => x + 1, 0);
  // Bumped to replay the guided tour from Settings; Study starts it when
  // it mounts (or is already showing the deck).
  const [tourNonce, setTourNonce] = useState(0);
  const consumeTour = useCallback(() => setTourNonce(0), []);
  const replayTutorial = () => {
    const deck = col.sortedDecks().find((d) => {
      const c = col.counts(d.id);
      return c.new + c.learn + c.review > 0;
    });
    if (!deck) {
      toast('Add or import a deck first, then open it to take the tour.');
      return;
    }
    setTourNonce((n) => n + 1);
    navigate(`study/${deck.id}`);
  };

  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme();
    mq.addEventListener('change', on);
    // Day rollover while the app stays open, and due counts that move
    // with the clock alone: intraday learning cards enter the count as
    // they come due (#342), so re-render on a timer and on return to
    // the foreground (timers are suspended while backgrounded) instead
    // of waiting for the next collection change.
    const refresh = () => {
      col.checkDayRollover();
      refreshCounts();
    };
    const t = setInterval(refresh, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mq.removeEventListener('change', on);
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        // Never hijack the shortcut while typing: Cmd/Ctrl+K in the editor
        // would navigate to Browse and abandon unsaved card text.
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        e.preventDefault();
        focusBrowseSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  let screen;
  switch (head ?? '') {
    case '':
      screen = <DeckList tree={tree} />;
      break;
    case 'deck':
      screen = <DeckDetail key={a} deckId={Number(a)} />;
      break;
    case 'study':
      screen = <Study key={a} deckId={Number(a)} tourNonce={tourNonce} onTourConsumed={consumeTour} />;
      break;
    case 'browse':
      screen = <Browse />;
      break;
    case 'add':
      screen = <AddScreen deckId={route.query.get('deck') ? Number(route.query.get('deck')) : undefined} />;
      break;
    case 'edit':
      screen = <EditScreen key={a} noteId={Number(a)} />;
      break;
    case 'info':
      screen = <CardInfo cardId={Number(a)} />;
      break;
    case 'stats':
      screen = <Stats />;
      break;
    case 'settings':
      screen = <SettingsScreen onShowTutorial={replayTutorial} />;
      break;
    case 'import':
      screen = <ImportScreen />;
      break;
    case 'trust':
      screen = <TrustScreen />;
      break;
    case 'options':
      screen = <DeckOptions key={a} deckId={Number(a)} />;
      break;
    case 'presets':
      screen = <Presets />;
      break;
    case 'filtered':
      screen = <FilteredDeckEditor key={a} deckId={a === 'new' ? undefined : Number(a)} />;
      break;
    case 'custom-study':
      screen = <CustomStudy deckId={Number(a)} />;
      break;
    case 'tags':
      screen = <TagsScreen />;
      break;
    case 'notetypes':
      screen = <NotetypesScreen />;
      break;
    case 'notetype':
      screen = <NotetypeEditor id={Number(a)} />;
      break;
    case 'help':
      screen = a === 'shortcuts' ? <ShortcutsHelp /> : <SearchHelp />;
      break;
    default:
      screen = <DeckList tree={tree} />;
  }
  void b;
  // The switch above builds (but does not mount) the deck UI vnode; the
  // session gate below replaces it before render when there is no open
  // collection, so no deck UI ever appears while signed out.
  if (snap.status === 'loading') {
    screen = (
      <div class="empty-state">
        <h2>Loading…</h2>
      </div>
    );
  } else if (!inCollection && head !== 'trust') {
    // The trust page (#317) is the one screen reachable signed out
    // besides sign-in itself: it holds no collection data, and a
    // cautious user reads it before deciding to create an account.
    screen = <AuthScreen />;
  }

  const hideTabs = !inCollection || head === 'study' || head === 'add' || head === 'edit';
  return (
    <div class="app">
      {inCollection && <Sidebar head={head} due={due} roots={tree} />}
      <div class="main">
        {screen}
        {!hideTabs && (
          <nav class="tabbar" aria-label="Main">
            <div class="tabbar-inner">
              {TABS.map((t) => (
                <a
                  href={`#/${t.path}`}
                  class={(head ?? '') === t.path || (head === 'deck' && t.path === '') ? 'active' : ''}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    el.classList.remove('pop');
                    void el.offsetWidth;
                    el.classList.add('pop');
                    el.addEventListener('animationend', () => el.classList.remove('pop'), { once: true });
                  }}
                >
                  <Icon name={t.icon} />
                  {t.label}
                  {t.path === '' && due > 0 && <span class="tab-badge">{due}</span>}
                </a>
              ))}
            </div>
          </nav>
        )}
        {/* On the study screen the toast renders in flow inside Study,
            above the grade buttons, so the overlay copy would cover the
            card (#285). The overlay still shows when the study route is
            gated by the sign-in/loading screen, where Study is absent. */}
        {toastState && !(inCollection && head === 'study') && (
          <ToastView toast={toastState} onClose={closeToast} />
        )}
        {addCard && <CardSheet deckId={addCard.deckId} onClose={closeAddCard} />}
        {snap.pendingDeletion && (
          <PendingDeletionPrompt key={snap.pendingDeletion.uid} email={snap.pendingDeletion.email} />
        )}
        {!snap.pendingDeletion && snap.pendingLink && (
          <PendingLinkPrompt
            key={`${snap.pendingLink.uid}-${snap.pendingLink.action}`}
            action={snap.pendingLink.action}
            email={snap.pendingLink.email}
          />
        )}
        {!snap.pendingDeletion && !snap.pendingLink && snap.deletionNotice && (
          <DeletionNoticeDialog message={snap.deletionNotice} />
        )}
        {!snap.pendingDeletion && !snap.pendingLink && !snap.deletionNotice && snap.linkNotice && (
          <LinkNoticeDialog message={snap.linkNotice} />
        )}
      </div>
    </div>
  );
}
