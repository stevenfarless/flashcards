import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { applyTheme, col, downloadFile, navigate, refreshStorageStatus, toast, useCol, useSession, useStorageStatus } from './state';
import { session } from './session';
import { friendlyAuthError } from '../core/auth';
import { isValidEmail, passwordError } from '../core/accounts';
import { Icon, NavBar, Sheet, Switch, confirm, prompt } from './components';
import type { GestureAction, Settings as S } from '../core/types';
import { DEFAULT_CONFIG_ID } from '../core/collection';
import { formatBytes } from '../core/storage';
import { syncClient, useSyncStatus } from './sync';
import { syncStatusLabel } from '../sync/client';
import { applyUpdate, updateStatusText, useUpdateCheck } from './swUpdate';
import { isStandaloneIos, promptInstall, useInstallState } from './install';
import { APP_VERSION, BUILD_COMMIT, CORRESPONDING_SOURCE_URL } from '../buildInfo';

// Redesign PR 4 — Settings (spec section 8).
//
// The mockup's look: group labels, 24px groups, 58px rows with 34px icon
// tiles, segmented theme control, stepper, switches, footnote, centred
// version line. Every existing row is kept, including all Advanced-mode
// rows — the mockup shows a subset, the real app keeps the rest, restyled
// to match.
//
// Two deliberate deviations from the mockup, both because the real app
// has no backing feature:
//  - No "Daily reminder" switch: the app has no reminder/notification
//    mechanism, so a switch would be dead UI.
//  - No "Last backup today / 4.2 MB" sub-line: the app does not track a
//    last-backup time or size, so the row states only what is true.

// ---------- row primitives ----------

function SetRow(props: {
  icon?: string;
  tile?: string;
  tint?: string;
  title: ComponentChildren;
  sub?: ComponentChildren;
  /** Static right-side content (a value or a chevron). */
  right?: ComponentChildren;
  /** Interactive right-side control (switch, stepper, segmented, select).
   * The row renders as a plain div then; `onToggle` fires for taps on the
   * row outside the control. */
  control?: ComponentChildren;
  onToggle?: () => void;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  chevron?: boolean;
  danger?: boolean;
}) {
  const inner = (
    <>
      {props.icon && (
        <span class="set-icon" style={{ background: props.tile ?? 'var(--accent)', color: props.tint ?? '#fff' }}>
          <Icon name={props.icon} size={20} />
        </span>
      )}
      <span class="set-text">
        <span class="t" style={props.danger ? { color: 'var(--red)' } : undefined}>
          {props.title}
        </span>
        {props.sub && <span class="d">{props.sub}</span>}
      </span>
      {props.right !== undefined && <span class="set-value">{props.right}</span>}
      {props.chevron && (
        <span class="set-value">
          <Icon name="chevron" size={18} />
        </span>
      )}
      {props.control}
    </>
  );
  const cls = `set-row${props.icon ? '' : ' no-icon'}`;
  if (props.href)
    return (
      <a class={cls} href={props.href} {...(props.external ? { target: '_blank', rel: 'noopener' } : {})}>
        {inner}
      </a>
    );
  if (props.onClick)
    return (
      <button class={cls} onClick={props.onClick}>
        {inner}
      </button>
    );
  return (
    <div
      class={`${cls} static`}
      onClick={
        props.onToggle
          ? (e) => {
              // Taps on the control itself already toggle it; the row only
              // toggles for taps elsewhere.
              if ((e.target as HTMLElement).closest('.switch, .stepper, .segmented, select, input')) return;
              props.onToggle!();
            }
          : undefined
      }
    >
      {inner}
    </div>
  );
}

function SetSwitch(props: {
  icon: string;
  tile: string;
  label: string;
  sub?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <SetRow
      icon={props.icon}
      tile={props.tile}
      title={props.label}
      sub={props.sub}
      control={<Switch checked={props.checked} onChange={props.onChange} label={props.label} />}
      onToggle={() => props.onChange(!props.checked)}
    />
  );
}

function SetStepper(props: {
  icon: string;
  tile: string;
  label: string;
  sub?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <SetRow
      icon={props.icon}
      tile={props.tile}
      title={props.label}
      sub={props.sub}
      control={
        <span class="stepper" role="group" aria-label={props.label}>
          <button aria-label={`Fewer ${props.label.toLowerCase()}`} onClick={() => props.onChange(Math.max(props.min, props.value - props.step))}>
            −
          </button>
          <output>{props.value}</output>
          <button aria-label={`More ${props.label.toLowerCase()}`} onClick={() => props.onChange(Math.min(props.max, props.value + props.step))}>
            +
          </button>
        </span>
      }
    />
  );
}

function SetSegmented<T extends string>(props: {
  icon: string;
  tile: string;
  label: string;
  value: T;
  options: { label: string; value: T }[];
  onChange: (v: T) => void;
}) {
  return (
    <SetRow
      icon={props.icon}
      tile={props.tile}
      title={props.label}
      control={
        <span class="segmented set-seg" role="group" aria-label={props.label}>
          {props.options.map((o) => (
            <button key={o.value} aria-pressed={o.value === props.value} onClick={() => props.onChange(o.value)}>
              {o.label}
            </button>
          ))}
        </span>
      }
    />
  );
}

function SetSelect<T extends string | number>(props: {
  icon: string;
  tile: string;
  label: string;
  sub?: string;
  value: T;
  options: { label: string; value: T }[];
  onChange: (v: T) => void;
}) {
  return (
    <SetRow
      icon={props.icon}
      tile={props.tile}
      title={props.label}
      sub={props.sub}
      control={
        <span class="set-value">
          <select
            class="set-select"
            aria-label={props.label}
            value={String(props.value)}
            onChange={(e) => {
              const raw = (e.target as HTMLSelectElement).value;
              const opt = props.options.find((o) => String(o.value) === raw);
              if (opt) props.onChange(opt.value);
            }}
          >
            {props.options.map((o) => (
              <option value={String(o.value)}>{o.label}</option>
            ))}
          </select>
          <Icon name="chevron" size={18} />
        </span>
      }
    />
  );
}

function SetNumber(props: {
  icon: string;
  tile: string;
  label: string;
  sub?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <SetRow
      icon={props.icon}
      tile={props.tile}
      title={props.label}
      sub={props.sub}
      control={
        <input
          class="set-number"
          type="number"
          inputMode="decimal"
          aria-label={props.label}
          value={props.value}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          onChange={(e) => {
            const v = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) props.onChange(Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, v)));
          }}
        />
      }
    />
  );
}

/**
 * Change-password dialog (#277): current password (re-authentication),
 * new password, and confirmation in one sheet, so a wrong current
 * password or a mismatched confirmation is reported in place and the
 * user can correct it without starting over. Success closes the sheet
 * with a toast; the session stays signed in.
 */
export function ChangePasswordDialog(props: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (!current) {
      setError('Enter your current password.');
      return;
    }
    const pwErr = passwordError(next);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    if (next !== confirmNext) {
      setError('The new passwords do not match.');
      return;
    }
    if (next === current) {
      setError('Choose a new password that is different from your current one.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.changePassword(current, next);
      toast('Password changed', undefined, { icon: 'check' });
      props.onClose();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      // Re-authentication reports a wrong current password as
      // invalid-credential (older projects: wrong-password). The
      // generic mapping ("Wrong email or password") would mislead
      // here, where no email was entered.
      setError(
        code === 'auth/invalid-credential' || code === 'auth/wrong-password'
          ? 'Current password is wrong. Your password was not changed.'
          : friendlyAuthError(err),
      );
      setBusy(false);
    }
  }

  const field = (
    label: string,
    value: string,
    setValue: (v: string) => void,
    autoComplete: string,
    autoFocus = false,
  ) => (
    <label class="field">
      <span>{label}</span>
      <input
        type="password"
        autoComplete={autoComplete}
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
    <Sheet
      title="Change password"
      onClose={() => {
        if (!busy) props.onClose();
      }}
    >
      <form class="dialog-body" onSubmit={submit}>
        <p class="muted" style="margin-top:0">
          Enter your current password, then choose a new one. You will stay signed in on this
          device. Other devices are not signed out instantly: they will need to sign in again
          with the new password when their session next refreshes.
        </p>
        {field('Current password', current, setCurrent, 'current-password', true)}
        {field('New password', next, setNext, 'new-password')}
        {field('Confirm new password', confirmNext, setConfirmNext, 'new-password')}
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
            {error}
          </p>
        )}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={busy} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? 'Changing…' : 'Change password'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Change-email dialog (#278): new address and current password
 * (re-authentication) in one sheet. Firebase sends a verification
 * link to the new address and the account email changes only when
 * that link is opened, so success is a pending state, not a done
 * state: the sheet says the old address stays in place until then.
 * The wording is conditional on purpose — with email enumeration
 * protection on, Firebase resolves without sending anything when
 * the new address already belongs to another account, so promising
 * the email arrived would sometimes be false.
 */
export function ChangeEmailDialog(props: { currentEmail: string | null; onClose: () => void }) {
  const [next, setNext] = useState('');
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    const email = next.trim();
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (props.currentEmail && email.toLowerCase() === props.currentEmail.toLowerCase()) {
      setError('That is already your account email address.');
      return;
    }
    if (!current) {
      setError('Enter your current password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.changeEmail(current, email);
      setSentTo(email);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      // As in the password dialog, a wrong current password must not
      // be reported as "Wrong email or password", and the generic
      // email-already-in-use wording ("Sign in instead") makes no
      // sense for someone already signed in.
      setError(
        code === 'auth/invalid-credential' || code === 'auth/wrong-password'
          ? 'Current password is wrong. No verification email was sent and your email was not changed.'
          : code === 'auth/email-already-in-use' || code === 'auth/credential-already-in-use'
            ? 'That email address is already used by another account. Your email was not changed.'
            : friendlyAuthError(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Change email"
      onClose={() => {
        if (!busy) props.onClose();
      }}
    >
      {sentTo ? (
        <div class="dialog-body">
          <p role="status" style="margin-top:0;line-height:1.5">
            If {sentTo} can be used for this account, a verification email is on its way there.
            Open the link in it to finish the change. Until then your account email stays{' '}
            {props.currentEmail ?? 'as it is'} and you sign in with that address; your password
            and decks do not change. If no email arrives in a few minutes, check your spam
            folder, or that address may already belong to another account.
          </p>
          <div class="dialog-actions">
            <button type="button" class="btn primary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form class="dialog-body" onSubmit={submit}>
          <p class="muted" style="margin-top:0">
            Enter the new address and your current password. A verification link will be sent to
            the new address, and your email changes only when you open it. Until then, you keep
            signing in with {props.currentEmail ?? 'your current address'}.
          </p>
          <label class="field">
            <span>New email</span>
            <input
              type="email"
              autoComplete="email"
              value={next}
              disabled={busy}
              autoFocus
              onInput={(e) => {
                setNext((e.target as HTMLInputElement).value);
                setError(null);
              }}
            />
          </label>
          <label class="field">
            <span>Current password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={current}
              disabled={busy}
              onInput={(e) => {
                setCurrent((e.target as HTMLInputElement).value);
                setError(null);
              }}
            />
          </label>
          {error && (
            <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
              {error}
            </p>
          )}
          <div class="dialog-actions">
            <button type="button" class="btn" disabled={busy} onClick={props.onClose}>
              Cancel
            </button>
            <button type="submit" class="btn primary" disabled={busy}>
              {busy ? 'Sending…' : 'Send verification email'}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

/**
 * Add-Google dialog (#280): current password first (re-authentication),
 * then Google — a popup where popups work, a redirect in the installed
 * iOS app. Errors stay in place so the user can correct the password
 * or read why that Google account cannot be added (already belonging
 * to a different account is refused, never merged).
 */
export function LinkGoogleDialog(props: { email: string | null; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const redirect = isStandaloneIos();

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (!current) {
      setError('Enter your current password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await session.linkGoogle(current);
      toast(
        result.redirecting
          ? 'Taking you to Google. Nothing is changed yet.'
          : 'Google sign-in added',
        undefined,
        result.redirecting ? undefined : { icon: 'check' },
      );
      props.onClose();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      setError(
        code === 'auth/invalid-credential' || code === 'auth/wrong-password'
          ? 'Current password is wrong. Google sign-in was not added.'
          : friendlyAuthError(err),
      );
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Add Google sign-in"
      onClose={() => {
        if (!busy) props.onClose();
      }}
    >
      <form class="dialog-body" onSubmit={submit}>
        <p class="muted" style="margin-top:0">
          Add Google as another way to sign in to this same account, with the same decks and sync.
          Enter your current password first, then confirm with Google.
          {redirect ? ' You will be taken to Google and brought back here.' : ''}
        </p>
        <label class="field">
          <span>Current password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={current}
            disabled={busy}
            autoFocus
            onInput={(e) => {
              setCurrent((e.target as HTMLInputElement).value);
              setError(null);
            }}
          />
        </label>
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
            {error}
          </p>
        )}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={busy} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? 'Adding…' : 'Add Google sign-in'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Add-password dialog (#280) for a Google account: choose a password
 * for the account's own email address, then confirm with Google. In
 * the installed iOS app the Google confirmation is a redirect and the
 * password is entered again on return — it is never stored to carry
 * across — so the copy says that before the page leaves.
 */
export function AddPasswordDialog(props: { email: string | null; onClose: () => void }) {
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const redirect = isStandaloneIos();

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    const pwErr = passwordError(next);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    if (next !== confirmNext) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await session.addPassword(next);
      toast(
        result.redirecting
          ? 'Taking you to Google to confirm. Nothing is changed yet.'
          : 'Password added',
        undefined,
        result.redirecting ? undefined : { icon: 'check' },
      );
      props.onClose();
    } catch (err) {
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
    <Sheet
      title="Add a password"
      onClose={() => {
        if (!busy) props.onClose();
      }}
    >
      <form class="dialog-body" onSubmit={submit}>
        <p class="muted" style="margin-top:0">
          Add a password so you can also sign in with {props.email ?? 'your email address'} and
          this password. It is the same account and the same decks. You will confirm with Google first.
          {redirect
            ? ' You will be taken to Google and brought back here, then asked to enter the password again to finish. It is not stored while you are away.'
            : ''}
        </p>
        {field('New password', next, setNext, true)}
        {field('Confirm new password', confirmNext, setConfirmNext)}
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
            {error}
          </p>
        )}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={busy} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? 'Adding…' : 'Add password'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Remove-method dialog (#280), only offered when both methods are
 * present. Confirmation uses the method that remains: the current
 * password to remove Google, Google to remove the password (by
 * redirect in the installed iOS app, with one more confirmation on
 * return). The last method is never offered for removal.
 */
export function RemoveSignInMethodDialog(props: {
  method: 'password' | 'google.com';
  email: string | null;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const removingGoogle = props.method === 'google.com';
  const redirect = !removingGoogle && isStandaloneIos();
  const title = removingGoogle ? 'Remove Google sign-in' : 'Remove password sign-in';

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (removingGoogle && !current) {
      setError('Enter your current password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await session.unlinkSignInMethod(
        props.method,
        removingGoogle ? current : undefined,
      );
      toast(
        result.redirecting
          ? 'Taking you to Google to confirm. Nothing is changed yet.'
          : removingGoogle
            ? 'Google sign-in removed'
            : 'Password sign-in removed',
        undefined,
        result.redirecting ? undefined : { icon: 'check' },
      );
      props.onClose();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      setError(
        code === 'auth/invalid-credential' || code === 'auth/wrong-password'
          ? 'Current password is wrong. Nothing was removed.'
          : friendlyAuthError(err),
      );
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={title}
      onClose={() => {
        if (!busy) props.onClose();
      }}
    >
      <form class="dialog-body" onSubmit={submit}>
        <p class="muted" style="margin-top:0">
          {removingGoogle
            ? `Google will no longer sign in to this account. You will sign in with ${props.email ?? 'your email address'} and your password. Your decks and sync do not change. Enter your current password to confirm.`
            : `Your password will no longer sign in to this account. You will sign in with Google only. Your decks and sync do not change. Confirm with Google to continue.${
                redirect
                  ? ' You will be taken to Google and brought back here, then asked once more before anything is removed.'
                  : ''
              }`}
        </p>
        {removingGoogle && (
          <label class="field">
            <span>Current password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={current}
              disabled={busy}
              autoFocus
              onInput={(e) => {
                setCurrent((e.target as HTMLInputElement).value);
                setError(null);
              }}
            />
          </label>
        )}
        {error && (
          <p role="alert" style="color:var(--danger);font-size:14px;margin:0 0 10px">
            {error}
          </p>
        )}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={busy} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" class="btn danger" disabled={busy}>
            {busy ? 'Removing…' : title}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function AccountGroup() {
  const snap = useSession();
  const [busy, setBusy] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [addingGoogle, setAddingGoogle] = useState(false);
  const [addingPassword, setAddingPassword] = useState(false);
  const [removingMethod, setRemovingMethod] = useState<'password' | 'google.com' | null>(null);
  if (snap.status === 'loading' || snap.status === 'signed-out') return null;
  if (snap.status === 'signed-in') {
    const hasPassword = !!snap.user?.providers?.includes('password');
    const hasGoogle = !!snap.user?.providers?.includes('google.com');
    return (
      <>
        <p class="set-group-label">Account</p>
        <div class="group">
          <SetRow
            icon="check"
            tile="#30d158"
            title={`Signed in as ${snap.user?.email ?? 'your account'}`}
            sub="Your decks on this device belong to this account. Another account on the same device keeps a separate collection."
          />
          {/* Sign-in methods (#280): what is added, what can be added,
              and removal only when the other method remains. Adding a
              method never merges accounts: a method that belongs to a
              different account is refused in the dialog. */}
          {hasPassword || hasGoogle ? (
            <>
              {hasPassword ? (
                <SetRow
                  title="Email and password"
                  sub={`Added. Sign in with ${snap.user?.email ?? 'your email address'} and your password.`}
                  right="Added"
                />
              ) : snap.user?.email ? (
                <SetRow
                  title="Add a password"
                  sub={`Also sign in with ${snap.user.email} and a password. Same account, same decks.`}
                  chevron
                  onClick={() => {
                    if (!busy) setAddingPassword(true);
                  }}
                />
              ) : (
                <SetRow
                  title="Email and password"
                  sub="Not added. This account has no email address to add a password for."
                />
              )}
              {hasGoogle ? (
                <SetRow
                  title="Google"
                  sub="Added. Sign in with your Google account."
                  right="Added"
                />
              ) : (
                <SetRow
                  title="Add Google sign-in"
                  sub="Also sign in with Google. Same account, same decks."
                  chevron
                  onClick={() => {
                    if (!busy) setAddingGoogle(true);
                  }}
                />
              )}
              {hasPassword && hasGoogle && (
                <>
                  <SetRow
                    title="Remove password sign-in"
                    sub="You will sign in with Google only."
                    chevron
                    onClick={() => {
                      if (!busy) setRemovingMethod('password');
                    }}
                  />
                  <SetRow
                    title="Remove Google sign-in"
                    sub="You will sign in with email and password only."
                    chevron
                    onClick={() => {
                      if (!busy) setRemovingMethod('google.com');
                    }}
                  />
                </>
              )}
            </>
          ) : (
            <SetRow
              title="Sign-in methods"
              sub="Sign out and sign in again to see or change how you sign in."
            />
          )}
          {hasPassword ? (
            <SetRow
              title="Change email"
              chevron
              onClick={() => {
                if (!busy) setChangingEmail(true);
              }}
            />
          ) : hasGoogle ? (
            // Google-only accounts' address is owned by Google
            // (#278); say so instead of offering a flow Firebase
            // would not honour.
            <SetRow
              title="Change email"
              sub="You sign in with Google, so your email address is managed by Google. Change it in your Google account."
            />
          ) : null}
          {hasPassword ? (
            <SetRow
              title="Change password"
              sub="You stay signed in here. Other devices will need the new password when their session refreshes."
              chevron
              onClick={() => {
                if (!busy) setChangingPassword(true);
              }}
            />
          ) : null}
          {/* Google-only accounts get "Add a password" above (#280)
              instead of a Change password row for a password they do
              not have (#277). */}
          {/* Sign-out scope (#279): the Firebase client cannot list or
              revoke other devices' sessions without a backend, so do
              not offer a "sign out everywhere" control here. State the
              limit at the point of action and point password accounts
              to the one real lever they have. */}
          <SetRow
            title={busy ? 'Signing out…' : 'Sign out'}
            sub={
              hasPassword
                ? 'This device only. To sign out other devices, change your password above.'
                : 'This device only. Other devices stay signed in; sign out on each one to remove it.'
            }
            danger
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              try {
                await session.signOut();
              } catch (e) {
                toast(friendlyAuthError(e));
              } finally {
                setBusy(false);
              }
            }}
          />
          <SetRow
            title={busy ? 'Deleting…' : 'Delete account'}
            danger
            onClick={async () => {
              if (busy) return;
              const googleOnly = hasGoogle && !hasPassword;
              // In the installed iOS app Google confirmation leaves
              // for Google and comes back (#252); say so before the
              // page navigates away, and that nothing is deleted
              // until the user confirms again on return.
              const redirectNote =
                googleOnly && isStandaloneIos()
                  ? ' You will be taken to Google to confirm it\'s you, then asked once more here before anything is deleted.'
                  : '';
              if (
                !(await confirm(
                  'Delete your account?',
                  `This permanently deletes your account, your synced data on the server, and this device's copy of your collection. Export a backup first if you want to keep your cards.${redirectNote}`,
                  'Delete account',
                  true,
                ))
              )
                return;
              // Re-authentication happens inside deleteAccount before
              // anything is deleted (#249); password accounts confirm
              // with their password here, Google accounts confirm with
              // Google there. Cancelling the prompt deletes nothing.
              let password: string | undefined;
              if (hasPassword) {
                const entered = await prompt('Confirm your password', '', {
                  message: 'Enter your password to confirm deleting your account. Nothing is deleted until this checks out.',
                  ok: 'Delete account',
                  type: 'password',
                });
                if (entered === null) return;
                password = entered;
              }
              setBusy(true);
              try {
                const result = await session.deleteAccount(password);
                toast(
                  result.redirecting
                    ? 'Taking you to Google to confirm. Nothing is deleted yet.'
                    : 'Account deleted',
                );
              } catch (e) {
                toast(friendlyAuthError(e));
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
        {addingGoogle && (
          <LinkGoogleDialog email={snap.user?.email ?? null} onClose={() => setAddingGoogle(false)} />
        )}
        {addingPassword && (
          <AddPasswordDialog email={snap.user?.email ?? null} onClose={() => setAddingPassword(false)} />
        )}
        {removingMethod && (
          <RemoveSignInMethodDialog
            method={removingMethod}
            email={snap.user?.email ?? null}
            onClose={() => setRemovingMethod(null)}
          />
        )}
        {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
        {changingEmail && (
          <ChangeEmailDialog
            currentEmail={snap.user?.email ?? null}
            onClose={() => setChangingEmail(false)}
          />
        )}
      </>
    );
  }
  return (
    <>
      <p class="set-group-label">Account</p>
      <div class="group">
        {session.authConfigured ? (
          <>
            <SetRow
              icon="settings"
              tile="#8e8e93"
              title="Not signed in"
              sub="Sign in to keep a separate collection for your account on this device."
            />
            <SetRow
              title="Sign in"
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                try {
                  await session.showAuthScreen();
                } catch (e) {
                  toast(friendlyAuthError(e));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </>
        ) : (
          <SetRow
            icon="settings"
            tile="#8e8e93"
            title="Not signed in"
            sub="Your decks stay only in this browser. Sign-in is not set up for this install yet."
          />
        )}
      </div>
    </>
  );
}

// Install guidance (#39): Chromium offers a real prompt, captured in
// install.ts; iOS Safari has none, so the row spells out the manual
// Add to Home Screen steps. Hidden where neither applies.
function InstallRow() {
  const state = useInstallState();
  if (state === 'unavailable') return null;
  if (state === 'installed')
    return (
      <SetRow
        icon="phone"
        tile="#30d158"
        title="Installed app"
        sub="Running from your home screen, exempt from Safari's seven-day storage cleanup."
      />
    );
  if (state === 'ios-manual')
    return (
      <SetRow
        icon="phone"
        tile="#bf5af2"
        title="Add to Home Screen"
        sub="In Safari, tap Share, then Add to Home Screen. The installed app keeps its cards safe from Safari's seven-day storage cleanup."
      />
    );
  return (
    <SetRow
      icon="phone"
      tile="#bf5af2"
      title="Install app"
      sub="Add Flashcards to your home screen for offline study."
      chevron
      onClick={() => void promptInstall()}
    />
  );
}

function StorageGroup() {
  const { status } = useStorageStatus();
  useEffect(() => void refreshStorageStatus(), []);
  const used = status?.usage !== undefined ? formatBytes(status.usage) : null;
  const quota = status?.quota !== undefined ? formatBytes(status.quota) : null;
  return (
    <>
      <p class="set-group-label">Storage</p>
      <div class="group">
        {status && (
          <SetRow
            icon="cloud"
            tile="#30d158"
            title={used || quota ? 'Storage used' : 'Storage usage unavailable'}
            sub={
              status.persisted
                ? 'Persistent storage is granted. Automatic eviction is restricted, but you can still clear site data or uninstall the app.'
                : undefined
            }
            right={used && quota ? `${used} of ${quota}` : used ?? undefined}
          />
        )}
        <InstallRow />
        <SetRow
          icon="phone"
          tile="#bf5af2"
          title="iPhone storage guide"
          sub="How to keep your cards safe from Safari's storage cleanup."
          href="https://github.com/stevenfarless/flashcards/blob/main/docs/ios-storage.md"
          external
          chevron
        />
      </div>
    </>
  );
}

function SyncGroup() {
  const st = useSyncStatus();
  if (st.state === 'disabled') {
    return (
      <>
        <p class="set-group-label">Sync</p>
        <div class="group">
          <SetRow icon="cloud" tile="#8e8e93" title="Local only" sub="Sign in to sync between devices. Signed out, your cards stay on this device." />
        </div>
      </>
    );
  }
  // Derived from the outbox as well as the client state (#245): with
  // changes still waiting, this must never read 'Up to date', whatever
  // state the client last reported.
  const pending = syncClient.pendingCount();
  const title = syncStatusLabel(st, pending);
  return (
    <>
      <p class="set-group-label">Sync</p>
      <div class="group">
        <SetRow
          icon="cloud"
          tile="#30d158"
          title={title}
          sub={[st.email, st.lastSync ? `last sync ${new Date(st.lastSync).toLocaleTimeString()}` : '', st.message].filter(Boolean).join(' · ')}
          right={pending ? `${pending} pending` : undefined}
        />
        <SetRow icon="refresh" tile="#0a84ff" title="Sync now" onClick={() => void syncClient.sync()} />
      </div>
      <p class="group-footer">Reviews, scheduling, flags, deck options, settings and card content sync to your account through Firestore. Images, audio and fonts stay on this device.</p>
    </>
  );
}

function UpdateCheckRow() {
  const [state, run] = useUpdateCheck();
  const checking = state.phase === 'checking';
  const ready = state.phase === 'done' && state.status === 'ready';
  const sub = checking
    ? 'Checking…'
    : ready
      ? 'Update ready. Tap to restart with the new version.'
      : state.phase === 'done'
        ? updateStatusText(state.status)
        : 'Check for a new version now.';
  return (
    <SetRow
      icon="refresh"
      tile="#0a84ff"
      title="Check for updates"
      sub={sub}
      onClick={() => {
        if (checking) return;
        if (ready) applyUpdate();
        else void run();
      }}
    />
  );
}

const GESTURES: { label: string; value: GestureAction }[] = [
  { label: 'Nothing', value: 'none' },
  { label: 'Show answer', value: 'showAnswer' },
  { label: 'Again', value: 'again' },
  { label: 'Hard', value: 'hard' },
  { label: 'Good', value: 'good' },
  { label: 'Easy', value: 'easy' },
  { label: 'Undo', value: 'undo' },
  { label: 'Bury card', value: 'bury' },
  { label: 'Suspend card', value: 'suspend' },
  { label: 'Mark note', value: 'mark' },
  { label: 'Flag', value: 'flag' },
  { label: 'Edit note', value: 'edit' },
  { label: 'Card info', value: 'info' },
  { label: 'Replay audio', value: 'replay' },
];

export function SettingsScreen(props: { onShowTutorial: () => void }) {
  useCol();
  const s = col.settings;
  const set = (patch: Partial<S>) => {
    col.saveSettings(patch);
    applyTheme();
  };
  const zone = (which: 'tapQuestion' | 'tapAnswer', side: 'left' | 'center' | 'right', label: string) => (
    <SetSelect
      icon="edit"
      tile="#8e8e93"
      label={label}
      value={s[which][side]}
      options={GESTURES}
      onChange={(v) => set({ [which]: { ...s[which], [side]: v } })}
    />
  );
  const swipe = (dir: 'left' | 'right' | 'up' | 'down', label: string) => (
    <SetSelect
      icon="refresh"
      tile="#8e8e93"
      label={label}
      value={s.swipe[dir]}
      options={GESTURES}
      onChange={(v) => set({ swipe: { ...s.swipe, [dir]: v } })}
    />
  );
  const advanced = !s.simpleMode;
  const defConf = col.configs.get(DEFAULT_CONFIG_ID);

  // Learn ahead is a switch in the Study group: on means "show learning
  // cards early", off means 0 minutes. Turning it back on restores the
  // last non-zero value instead of silently resetting to 20.
  const learnAheadOn = s.learnAheadMins > 0;
  const setLearnAhead = (on: boolean) => {
    if (on) {
      const prev = Number(localStorage.getItem('learnAhead.prev') ?? 20);
      set({ learnAheadMins: prev > 0 ? prev : 20 });
    } else {
      if (s.learnAheadMins > 0) localStorage.setItem('learnAhead.prev', String(s.learnAheadMins));
      set({ learnAheadMins: 0 });
    }
  };

  const doBackup = async () => {
    const { makeBackup } = await import('../importers/backup');
    const b = await makeBackup(col);
    downloadFile(`flashcards-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(b), 'application/json');
    toast('Backup downloaded', undefined, { icon: 'check' });
  };
  const doExportAll = async () => {
    const { makeBackup } = await import('../importers/backup');
    const ids = new Set([...col.decks.values()].map((d) => d.id));
    const b = await makeBackup(col, { deckIds: ids });
    downloadFile(`flashcards-decks-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(b), 'application/json');
    toast('All decks exported', undefined, { icon: 'check' });
  };

  return (
    <div class="screen">
      <NavBar title="Settings" />
      <div class="content settings">
        <div class="large-head">
          <h2>Settings</h2>
        </div>
        <div class="settings-wrap">
          <p class="set-group-label">Mode</p>
          <div class="group">
            <SetSwitch
              icon="settings"
              tile="#8e8e93"
              label="Advanced"
              sub="Show all settings: scheduler, deck presets, gestures, note types, and more"
              checked={advanced}
              onChange={(v) => set({ simpleMode: !v })}
            />
          </div>

          {s.simpleMode && (
            <>
              <p class="set-group-label">Study tips</p>
              <div class="group">
                <SetRow title="Study a little every day." />
                <SetRow title="Do due reviews before new cards." />
                <SetRow title="Keep each card to one fact." />
                <SetRow title="Grade honestly: Good is the go-to, Again is for forgotten cards." />
              </div>
            </>
          )}

          <SyncGroup />
          <AccountGroup />
          <StorageGroup />

          <p class="set-group-label">Appearance</p>
          <div class="group">
            <SetSegmented
              icon="moon"
              tile="#5856d6"
              label="Theme"
              value={s.theme}
              options={[
                { label: 'System', value: 'system' },
                { label: 'Light', value: 'light' },
                { label: 'Dark', value: 'dark' },
              ]}
              onChange={(theme) => set({ theme })}
            />
            <SetSelect
              icon="list"
              tile="#8e8e93"
              label="Card font size"
              value={s.fontScale}
              options={[0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8].map((v) => ({ label: `${Math.round(v * 100)}%`, value: v }))}
              onChange={(fontScale) => set({ fontScale })}
            />
          </div>

          {defConf && (
            <>
              <p class="set-group-label">Study</p>
              <div class="group">
                {s.simpleMode && (
                  <SetStepper
                    icon="add"
                    tile="#0a84ff"
                    label="New cards per day"
                    sub={`About ${defConf.newPerDay * 10} reviews a day. Applies to the Default preset.`}
                    value={defConf.newPerDay}
                    min={0}
                    max={60}
                    step={5}
                    onChange={(newPerDay) => col.saveConfig({ ...defConf, newPerDay })}
                  />
                )}
                <SetSwitch
                  icon="clock"
                  tile="#ff9f0a"
                  label="Learn ahead"
                  sub="Show learning cards early when nothing else is due."
                  checked={learnAheadOn}
                  onChange={setLearnAhead}
                />
                <SetSwitch
                  icon="speaker"
                  tile="#30b0c7"
                  label="Play audio automatically"
                  sub="Play each card's audio as it appears."
                  checked={s.autoplayAudio ?? false}
                  onChange={(autoplayAudio) => set({ autoplayAudio })}
                />
              </div>
              <p class="set-foot">
                With Learn ahead off, finishing your due cards shows a clear &lsquo;done for now&rsquo; with the time of your next review. A card you
                just graded never silently comes straight back.
              </p>
            </>
          )}

          <p class="set-group-label">Your data</p>
          <div class="group">
            <SetRow
              icon="cloud"
              tile="#30d158"
              title="Back up now"
              sub="Everything incl. review history and media, as JSON. Restore by importing it."
              onClick={() => void doBackup()}
              chevron
            />
            <SetRow
              icon="share"
              tile="#64d2ff"
              title="Export all decks"
              sub="Every deck as JSON, in the deck-export format."
              onClick={() => void doExportAll()}
              chevron
            />
            <SetRow
              icon="info"
              tile="#8e8e93"
              title="Who runs this and where your data lives"
              sub="What syncs, what never leaves this device, and how to export everything and leave."
              href="#/trust"
              chevron
            />
          </div>

          <p class="set-group-label">About</p>
          <div class="group">
            <SetRow
              icon="book"
              tile="#8e8e93"
              title="Scheduling"
              sub={s.scheduler === 'fsrs' ? 'FSRS, the same algorithm Anki uses.' : 'SM-2, Anki’s legacy ease-factor algorithm.'}
            />
            <UpdateCheckRow />
          </div>

          {advanced && (
            <>
              <p class="set-group-label">Review</p>
              <div class="group">
                <SetSelect
                  icon="book"
                  tile="#8e8e93"
                  label="Scheduler"
                  sub={s.scheduler === 'fsrs' ? 'FSRS-6: intervals from a memory model and your desired retention' : 'SM-2: Anki’s legacy ease-factor algorithm'}
                  value={s.scheduler}
                  options={[
                    { label: 'FSRS', value: 'fsrs' },
                    { label: 'SM-2 (legacy)', value: 'sm2' },
                  ]}
                  onChange={(scheduler) => set({ scheduler })}
                />
                <SetSwitch
                  icon="info"
                  tile="#8e8e93"
                  label="Show next interval on buttons"
                  checked={s.showIntervals}
                  onChange={(showIntervals) => set({ showIntervals })}
                />
                <SetSwitch
                  icon="list"
                  tile="#8e8e93"
                  label="Show remaining card count"
                  checked={s.showRemaining}
                  onChange={(showRemaining) => set({ showRemaining })}
                />
                <SetSwitch
                  icon="refresh"
                  tile="#8e8e93"
                  label="Interval fuzz"
                  sub="Randomize review intervals slightly so cards added together spread out"
                  checked={s.fuzz}
                  onChange={(fuzz) => set({ fuzz })}
                />
                <SetSwitch
                  icon="list"
                  tile="#8e8e93"
                  label="Load balancer"
                  sub="Fuzz lands on emptier days to level your daily workload, as in Anki. Easy days are set per preset in deck options"
                  checked={s.loadBalancer}
                  onChange={(loadBalancer) => set({ loadBalancer })}
                />
                <SetNumber icon="clock" tile="#8e8e93" label="Next day starts at (hour)" value={s.rolloverHour} min={0} max={23} onChange={(rolloverHour) => set({ rolloverHour })} />
                <SetNumber
                  icon="clock"
                  tile="#8e8e93"
                  label="Learn ahead limit (minutes)"
                  value={s.learnAheadMins}
                  min={0}
                  max={120}
                  onChange={(learnAheadMins) => set({ learnAheadMins })}
                />
                <SetSwitch
                  icon="add"
                  tile="#8e8e93"
                  label="New cards ignore review limit"
                  checked={s.newIgnoresReviewLimit}
                  onChange={(newIgnoresReviewLimit) => set({ newIgnoresReviewLimit })}
                />
              </div>
              <p class="group-footer">Daily limits, learning steps and desired retention live in each deck's options preset.</p>

              <p class="set-group-label">Tap zones: question side</p>
              <div class="group">
                {zone('tapQuestion', 'left', 'Left')}
                {zone('tapQuestion', 'center', 'Center')}
                {zone('tapQuestion', 'right', 'Right')}
              </div>
              <p class="set-group-label">Tap zones: answer side</p>
              <div class="group">
                {zone('tapAnswer', 'left', 'Left')}
                {zone('tapAnswer', 'center', 'Center')}
                {zone('tapAnswer', 'right', 'Right')}
              </div>
              <p class="set-group-label">Swipe gestures</p>
              <div class="group">
                {swipe('left', 'Swipe left')}
                {swipe('right', 'Swipe right')}
                {swipe('up', 'Swipe up')}
                {swipe('down', 'Swipe down')}
              </div>
              <p class="group-footer">Swiping before the answer is shown reveals it. Vertical swipes only work when the card doesn't scroll.</p>
            </>
          )}

          <p class="set-group-label">Collection</p>
          <div class="group">
            {advanced && <SetRow icon="settings" tile="#8e8e93" title="Deck option presets" href="#/presets" chevron />}
            <SetRow icon="tag" tile="#8e8e93" title="Tags" href="#/tags" chevron />
            {advanced && <SetRow icon="list" tile="#8e8e93" title="Note types" href="#/notetypes" chevron />}
            <SetRow icon="import" tile="#8e8e93" title="Import / export / backup" href="#/import" chevron />
            {advanced && <SetRow icon="info" tile="#8e8e93" title="Keyboard shortcuts" href="#/help/shortcuts" chevron />}
            <SetRow icon="play" tile="#8e8e93" title="Show tutorial" sub="Walk through the basics again" onClick={() => props.onShowTutorial()} />
          </div>

          <div class="group">
            <SetRow
              icon="trash"
              tile="var(--red-tint)"
              tint="var(--red)"
              title="Erase local data"
              danger
              onClick={async () => {
                const synced = syncClient.status.state !== 'disabled';
                const msg = synced
                  ? 'Local data in this browser will be erased. Synced data stays on the server and is downloaded again on next sync.'
                  : 'All decks, cards, review history and media in this browser will be erased. Export a backup first if you want to keep them.';
                if (!(await confirm('Erase local data?', msg, 'Erase', true))) return;
                await col.wipe();
                applyTheme();
                toast('Collection erased');
                navigate('', true);
                if (synced) location.reload();
              }}
            />
          </div>
          <p class="set-group-label">Legal</p>
          <div class="group">
            <SetRow
              title="Portions copyright © 2026 Steven Farless, Mark Lynch and other contributors"
              sub="This application is provided without warranty. You may copy, modify, and convey GPL-licensed portions under GPL-3.0-only. Retained upstream portions remain under the MIT license; see the third-party notices below. Anki is a trademark of Ankitects Pty Ltd. This independent project is not affiliated with or endorsed by Ankitects."
            />
            <SetRow
              title="App version"
              sub={
                BUILD_COMMIT === 'main'
                  ? `Flashcards ${APP_VERSION} (exact build commit unavailable). Include this in bug reports.`
                  : `Flashcards ${APP_VERSION}, build commit ${BUILD_COMMIT.slice(0, 12)}. Include this in bug reports.`
              }
            />
            <SetRow
              title="Corresponding Source"
              sub={
                BUILD_COMMIT === 'main'
                  ? 'Source code for this build (main branch; exact build commit unavailable), under GPL-3.0-only.'
                  : `Source code for this build, commit ${BUILD_COMMIT.slice(0, 12)}, under GPL-3.0-only.`
              }
              href={CORRESPONDING_SOURCE_URL}
              external
              chevron
            />
            <SetRow
              title="GPL-3.0-only license"
              href={`${import.meta.env.BASE_URL}LICENSE`}
              external
              chevron
            />
            <SetRow
              title="Third-party notices and licenses"
              href={`${import.meta.env.BASE_URL}THIRD_PARTY_NOTICES.md`}
              external
              chevron
            />
          </div>
          <p class="version-line">
            {col.cards.size} cards · {col.notes.size} notes · {col.revlog.size} reviews
            <br />
            Open source ·{' '}
            <a href="https://github.com/stevenfarless/flashcards" target="_blank" rel="noopener">
              GitHub
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsHelp() {
  const rows: [string, string][] = [
    ['Space / Enter', 'Show answer'],
    ['1 2 3 4', 'Again / Hard / Good / Easy'],
    ['u, z, Ctrl+Z', 'Undo'],
    ['e', 'Edit note'],
    ['i', 'Card info'],
    ['-', 'Bury card'],
    ['=', 'Bury note'],
    ['@', 'Suspend card'],
    ['!', 'Suspend note'],
    ['*', 'Mark note'],
    ['Ctrl+1 … Ctrl+7', 'Toggle flag colour (Ctrl+0 removes)'],
    ['r', 'Replay audio'],
    ['Esc', 'Leave study'],
    ['Ctrl+Enter', 'Add / save in the editor'],
    ['Ctrl+Shift+C', 'Cloze deletion in the editor'],
  ];
  return (
    <div class="screen">
      <NavBar title="Keyboard Shortcuts" backTo="settings" add={false} />
      <div class="content">
        <div class="group">
          {rows.map(([k, v]) => (
            <div class="row static">
              <div class="grow">{v}</div>
              <span class="kbd">{k}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
