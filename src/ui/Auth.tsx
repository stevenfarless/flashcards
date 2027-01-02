/**
 * First screen (issues #33, #352). Shown when Firebase Auth is configured,
 * no account is signed in, and the device's startup choice is not
 * local-only mode (#341). "Get started" (local-only mode, no account) is
 * the primary action; signing in to sync is the clearly labelled opt-in
 * below it, via email/password or Google (redirect flow).
 *
 * "Forgot password?" (#276) switches the same screen to a reset mode:
 * the email field (prefilled with whatever was typed) and a send button,
 * no password field. The confirmation wording is neutral — it reads the
 * same whether or not an account exists for the address — and the copy
 * points Google sign-in users back to the Google button, since they have
 * no password to reset. Switching between sign-in, create-account, and
 * reset modes moves focus to the email field, since the button that
 * triggered the switch can unmount and would otherwise drop focus to
 * the body (#288).
 *
 * A successful sign-in hands off to the account session, which opens that
 * account's collection; this screen never touches decks itself.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { session } from './session';
import { useSession } from './state';
import { isValidEmail, passwordError } from '../core/accounts';
import { friendlyAuthError } from '../core/auth';
import { NavBar } from './components';

type AuthMode = 'signin' | 'signup' | 'reset';

export function AuthScreen() {
  const snap = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<AuthMode>('signin');
  const [error, setError] = useState<string | null>(snap.authError);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState<{ uid: string; email: string | null }[]>([]);
  const emailRef = useRef<HTMLInputElement>(null);

  // Refetch whenever the session snapshot changes, not only on mount:
  // account deletion shows this screen (via the auth-state listener)
  // before the deleted account is removed from the known-accounts list,
  // and the screen is not remounted when deletion finishes, so a
  // mount-only load would keep listing the deleted email until reload
  // (#246).
  useEffect(() => {
    void session.getKnownAccounts().then(setKnown);
  }, [snap]);

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setNotice(null);
    // The button that triggered the switch can unmount in the new
    // mode ("Forgot password?", "Back to sign in"), which would drop
    // keyboard/screen-reader focus to the body with no announcement of
    // the new mode (#288). The email field is the first field in every
    // mode and stays mounted across the switch, so move focus there;
    // the NavBar title is transparent until scroll on a scrollable
    // page, so the heading would be an invisible focus target.
    emailRef.current?.focus();
  }

  async function submit(e: Event) {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      setNotice(null);
      return;
    }
    if (mode === 'reset') {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await session.requestPasswordReset(email);
        // Neutral on purpose (#276): the session resolves the same way
        // for an unknown address, so this wording must not claim an
        // account exists or that an email definitely arrived.
        setNotice(
          `If an account exists for ${email.trim()}, a password reset email is on its way. ` +
            'Check your inbox. Check spam if it does not arrive in a few minutes.',
        );
      } catch (err) {
        setError(friendlyAuthError(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const pwErr = passwordError(password);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') await session.signInWithEmail(email, password);
      else await session.signUpWithEmail(email, password);
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    setBusy(true);
    setError(null);
    try {
      // On success the page navigates to Google and back; busy stays set until then.
      await session.signInWithGoogle();
    } catch (err) {
      setError(friendlyAuthError(err));
      setBusy(false);
    }
  }

  const knownWithEmail = known.filter((a) => a.email);
  return (
    <div class="screen">
      <NavBar title={mode === 'reset' ? 'Reset password' : 'Welcome'} add={false} />
      <div class="content">
        {mode === 'reset' ? (
          <p class="muted" style="font-size:15px;line-height:1.5">
            Enter your account email. We will send a link to choose a new password. If you sign in with
            Google, go back and use Continue with Google instead.
          </p>
        ) : (
          <>
            <section aria-label="Get started">
              <h2 style="font-size:27px;font-weight:800;letter-spacing:-.02em;line-height:1.15;margin:4px 0 8px">
                Study your Anki decks for free.
              </h2>
              <p class="muted" style="font-size:15px;line-height:1.5;margin:0 0 16px">
                Free and open source, with FSRS scheduling. Import a deck, make your own cards, or try the
                sample deck.
              </p>
              <button
                type="button"
                class="primary-btn"
                disabled={busy}
                onClick={() => void session.continueLocally()}
              >
                Get started
              </button>
              <p class="hint-text" style="margin-top:10px">
                No account needed. Decks stay in this browser. Signed in here before? Sign in below to see
                those decks.
              </p>
              <p style="margin:14px 0 0">
                <a href="#/trust">Who runs this and where your data lives</a>
              </p>
            </section>
            <h3 style="font-size:20px;font-weight:700;letter-spacing:-.015em;margin:28px 0 6px">
              {mode === 'signup' ? 'Create an account to sync' : 'Sign in to sync'}
            </h3>
            <p class="muted" style="font-size:15px;line-height:1.5;margin:0">
              {mode === 'signup' ? 'Creating an account is optional.' : 'Signing in is optional.'} It syncs
              decks, cards, and review history between devices. Images, audio and fonts do not sync. They
              stay on the importing device. To move them, export the deck from that device and import it on
              the other.
            </p>
          </>
        )}
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;line-height:1.5;margin:16px 0 0">
            {error}
          </p>
        )}
        <form
          onSubmit={submit}
          style="display:flex;flex-direction:column;gap:12px;margin:16px 0"
        >
          <label class="field">
            <span>Email</span>
            <input
              ref={emailRef}
              type="email"
              autoComplete="email"
              value={email}
              disabled={busy}
              onInput={(e) => {
                setEmail((e.target as HTMLInputElement).value);
                setError(null);
                setNotice(null);
              }}
            />
          </label>
          {mode !== 'reset' && (
            <label class="field">
              <span>Password</span>
              <input
                type="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                value={password}
                disabled={busy}
                onInput={(e) => {
                  setPassword((e.target as HTMLInputElement).value);
                  setError(null);
                }}
              />
            </label>
          )}
          {mode === 'signin' && (
            <button
              type="button"
              class="text-btn"
              style="align-self:flex-end;min-height:44px"
              disabled={busy}
              onClick={() => switchMode('reset')}
            >
              Forgot password?
            </button>
          )}
          {notice && (
            <p role="status" style="font-size:14px;line-height:1.5;margin:0">
              {notice}
            </p>
          )}
          <button type="submit" class={mode === 'reset' ? 'btn primary block' : 'btn block'} disabled={busy}>
            {busy
              ? 'Please wait…'
              : mode === 'reset'
                ? notice
                  ? 'Send again'
                  : 'Send reset email'
                : mode === 'signin'
                  ? 'Sign in'
                  : 'Create account'}
          </button>
          {mode === 'reset' ? (
            <button type="button" class="btn block" disabled={busy} onClick={() => switchMode('signin')}>
              Back to sign in
            </button>
          ) : (
            <>
              <button
                type="button"
                class="btn block"
                disabled={busy}
                onClick={() => switchMode(mode === 'signin' ? 'signup' : 'signin')}
              >
                {mode === 'signin' ? 'No account yet? Create one' : 'Already have an account? Sign in'}
              </button>
              <button type="button" class="btn block" disabled={busy} onClick={() => void google()}>
                Continue with Google
              </button>
            </>
          )}
        </form>
        {knownWithEmail.length > 0 && (
          <>
            <div class="group-title">Previously signed in on this device</div>
            <div class="group">
              {knownWithEmail.map((a) => (
                <button
                  key={a.uid}
                  class="row"
                  type="button"
                  onClick={() => {
                    setEmail(a.email!);
                    setError(null);
                    setNotice(null);
                    // In reset mode the tap just fills the address to
                    // reset; elsewhere it returns to sign-in as before.
                    if (mode !== 'reset') setMode('signin');
                  }}
                >
                  <div class="grow">{a.email}</div>
                </button>
              ))}
            </div>
          </>
        )}
        {mode === 'reset' && (
          <p style="margin:16px 0 0">
            <a href="#/trust">Who runs this and where your data lives</a>
          </p>
        )}
      </div>
    </div>
  );
}
