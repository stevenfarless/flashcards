/**
 * Pending sign-in-method intent for redirect flows (#280).
 *
 * Adding or removing a sign-in method re-authenticates first. Where
 * Google is involved that confirmation uses a popup when popups work,
 * but popups are unreliable in an installed iOS PWA, so there (and
 * whenever a popup is blocked or unavailable) the app uses Firebase's
 * redirect flow instead: the page leaves for Google and comes back.
 *
 * Three actions cross that round trip:
 * - 'link-google': the redirect itself links Google to a password
 *   account (linkWithRedirect). On return the link is already done;
 *   the intent only lets the app report the outcome for the right
 *   account instead of silently landing back in the app.
 * - 'add-password': the redirect re-authenticates a Google account.
 *   The new password is never persisted, so on return the user is
 *   asked to enter it again before linkWithCredential runs.
 * - 'unlink-password': the redirect re-authenticates with Google —
 *   the method that remains — and on return the user confirms once
 *   more before the password provider is removed.
 *
 * The intent carries no credentials and no email: only the account
 * uid it belongs to, the action, when it was created and expires,
 * and (for 'unlink-password') the account's auth time before leaving.
 * On return it is honoured only for the same account, unexpired, with
 * the redirect outcome the action needs. Anything else — cancelled at
 * Google, a different account, an expired intent, a stale
 * authentication — clears the intent and changes nothing.
 *
 * Proving Google matters most for 'unlink-password', where both
 * methods are on the account and a recent authentication could be a
 * password sign-in that never went near Google. A bare recent auth
 * time therefore does not resume that action: either Firebase
 * reports this load's redirect re-authenticated the account, or the
 * ID token shows a Google sign-in (sign_in_provider 'google.com')
 * whose auth time moved past the baseline captured before leaving.
 * 'add-password' starts from a Google-only account, so a recent
 * authentication there can only be Google and the auth-time proof
 * the deletion flow uses (#252) is enough.
 */
import { isAuthTimeRecent } from './pendingDeletion';

/** How long a pending sign-in-method intent stays valid across the redirect. */
export const PENDING_LINK_TTL_MS = 15 * 60_000;

/** Clock-skew allowance between this device and Firebase's auth time. */
const CLOCK_SKEW_MS = 60_000;

export type PendingLinkAction = 'link-google' | 'add-password' | 'unlink-password';

export interface PendingLinkIntent {
  v: 1;
  /** The account this action belongs to; never honoured for another. */
  uid: string;
  action: PendingLinkAction;
  createdAt: number;
  expiresAt: number;
  /**
   * The account's auth time (ms) before the redirect left, for
   * 'unlink-password'; null when it could not be read or the action
   * does not need it. On return, a Google auth time that has moved
   * past this baseline is what proves the Google confirmation
   * happened, as opposed to a Google sign-in from before the user
   * started removing the password.
   */
  baselineAuthTimeMs: number | null;
}

export function createPendingLinkIntent(
  uid: string,
  action: PendingLinkAction,
  now: number,
  baselineAuthTimeMs: number | null = null,
): PendingLinkIntent {
  return {
    v: 1,
    uid,
    action,
    createdAt: now,
    expiresAt: now + PENDING_LINK_TTL_MS,
    baselineAuthTimeMs:
      baselineAuthTimeMs !== null && Number.isFinite(baselineAuthTimeMs)
        ? baselineAuthTimeMs
        : null,
  };
}

/** Minimal key-value storage seam (production: localStorage). */
export interface PendingLinkStore {
  load(): PendingLinkIntent | null;
  save(intent: PendingLinkIntent): void;
  clear(): void;
}

export const PENDING_LINK_KEY = 'flashcards.pending-sign-in-method.v1';

const ACTIONS: PendingLinkAction[] = ['link-google', 'add-password', 'unlink-password'];

function parseIntent(raw: string | null): PendingLinkIntent | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingLinkIntent>;
    if (
      value.v !== 1 ||
      typeof value.uid !== 'string' ||
      value.uid.length === 0 ||
      !ACTIONS.includes(value.action as PendingLinkAction) ||
      typeof value.createdAt !== 'number' ||
      !Number.isFinite(value.createdAt) ||
      typeof value.expiresAt !== 'number' ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= value.createdAt ||
      // Absent on intents stored before the baseline existed: those
      // read as no baseline, so only a reported redirect
      // re-authentication can resume them. A present but malformed
      // baseline drops the intent instead of guessing.
      (value.baselineAuthTimeMs !== undefined &&
        value.baselineAuthTimeMs !== null &&
        (typeof value.baselineAuthTimeMs !== 'number' ||
          !Number.isFinite(value.baselineAuthTimeMs)))
    ) {
      return null;
    }
    return {
      v: 1,
      uid: value.uid,
      action: value.action as PendingLinkAction,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
      baselineAuthTimeMs: value.baselineAuthTimeMs ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * localStorage-backed store. Storage can be unavailable (private
 * browsing, quota); failures are swallowed on save/clear and read as
 * "no intent", which fails safe: the user starts again from Settings
 * and nothing has changed. Callers that need the intent to survive
 * the redirect verify the save by reading it back before leaving.
 */
export function localStoragePendingLinkStore(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined =
    typeof localStorage !== 'undefined' ? localStorage : undefined,
): PendingLinkStore {
  return {
    load() {
      if (!storage) return null;
      let raw: string | null = null;
      try {
        raw = storage.getItem(PENDING_LINK_KEY);
      } catch {
        return null;
      }
      const intent = parseIntent(raw);
      if (raw !== null && intent === null) {
        try {
          storage.removeItem(PENDING_LINK_KEY);
        } catch {
          /* nothing else to do */
        }
      }
      return intent;
    },
    save(intent) {
      try {
        storage?.setItem(PENDING_LINK_KEY, JSON.stringify(intent));
      } catch {
        /* the caller reads back and fails before leaving if needed */
      }
    },
    clear() {
      try {
        storage?.removeItem(PENDING_LINK_KEY);
      } catch {
        /* expiry bounds a leftover intent */
      }
    },
  };
}

export type PendingLinkOutcome =
  /** No intent was stored. */
  | { kind: 'none' }
  /** The redirect linked Google to this account; already done. */
  | { kind: 'linked'; intent: PendingLinkIntent }
  /** Re-authenticated by redirect; ask the user to finish in the app. */
  | { kind: 'resume'; intent: PendingLinkIntent; redirectReauthenticated: boolean }
  /** The intent outlived its TTL. */
  | { kind: 'expired' }
  /** A different account (or none) is signed in now. */
  | { kind: 'wrong-account' }
  /** The redirect itself reported an error (cancelled, already in use, …). */
  | { kind: 'redirect-error'; intent: PendingLinkIntent; error: string; errorCode: string | null }
  /** Back without the outcome the action needs: cancelled or abandoned. */
  | { kind: 'not-confirmed'; intent: PendingLinkIntent }
  /** Re-authenticated, but too long ago to act on safely now. */
  | { kind: 'stale-auth'; intent: PendingLinkIntent };

export interface PendingLinkCheck {
  intent: PendingLinkIntent | null;
  /** Uid of the account signed in on return, if any. */
  uid: string | null;
  /** Provider ids on the signed-in account, if known. */
  providers: string[];
  /** Firebase operation the returning redirect completed, if any. */
  operationType: string | null;
  /** Uid the returning redirect authenticated, if any. */
  redirectUid: string | null;
  /** When the signed-in account last authenticated (ms), if known. */
  authTimeMs: number | null;
  /** Provider the last authentication used (sign_in_provider), if known. */
  signInProvider?: string | null;
  /** Friendly message when the redirect that just returned failed. */
  redirectError?: string | null;
  redirectErrorCode?: string | null;
  now: number;
}

/**
 * True when the ID token itself proves a Google confirmation for
 * this intent: the last authentication used Google, its auth time
 * moved past the baseline captured before the redirect, and it is
 * not from before the intent was created (clock skew aside). A
 * recent password sign-in, a Google sign-in from before the user
 * started, and an unreadable baseline all fail this, on purpose.
 */
export function hasGoogleAuthProof(
  intent: PendingLinkIntent,
  authTimeMs: number | null,
  signInProvider: string | null | undefined,
): boolean {
  return (
    signInProvider === 'google.com' &&
    intent.baselineAuthTimeMs !== null &&
    authTimeMs !== null &&
    Number.isFinite(authTimeMs) &&
    authTimeMs > intent.baselineAuthTimeMs &&
    authTimeMs >= intent.createdAt - CLOCK_SKEW_MS
  );
}

/**
 * Decides what a stored intent means on return. Pure: the caller
 * clears the intent for every outcome except 'resume' (which keeps it
 * until the user finishes or cancels) and shows the matching notice.
 * Nothing here changes any sign-in method.
 */
export function evaluatePendingLink(check: PendingLinkCheck): PendingLinkOutcome {
  const { intent } = check;
  if (!intent) return { kind: 'none' };
  const sameAccount = check.uid !== null && check.uid === intent.uid;
  // A completed Google link is a fact about the account, not a
  // permission to do something else, so it is reported even if the
  // round trip outlived the intent: claiming failure when Google was
  // in fact added would send the user to retry a done action.
  if (
    intent.action === 'link-google' &&
    sameAccount &&
    check.providers.includes('google.com') &&
    !check.redirectError
  ) {
    return { kind: 'linked', intent };
  }
  if (check.now > intent.expiresAt) return { kind: 'expired' };
  if (check.redirectError) {
    return {
      kind: 'redirect-error',
      intent,
      error: check.redirectError,
      errorCode: check.redirectErrorCode ?? null,
    };
  }
  if (!sameAccount) return { kind: 'wrong-account' };
  if (intent.action === 'link-google') {
    // Back, same account, no error, but Google is not on the account:
    // the link was abandoned at Google.
    return { kind: 'not-confirmed', intent };
  }
  const redirectReauthenticated =
    check.operationType === 'reauthenticate' && check.redirectUid === intent.uid;
  const authAfterIntent =
    check.authTimeMs !== null && check.authTimeMs >= intent.createdAt - CLOCK_SKEW_MS;
  // 'unlink-password' must prove Google, the method that remains:
  // both methods are on the account, so a recent auth time alone
  // could be a password sign-in after abandoning the redirect, and
  // resuming on it would remove the password without Google ever
  // being confirmed. 'add-password' starts Google-only, where a
  // recent authentication can only be Google.
  const proven =
    redirectReauthenticated ||
    (intent.action === 'unlink-password'
      ? hasGoogleAuthProof(intent, check.authTimeMs, check.signInProvider)
      : authAfterIntent);
  if (proven) {
    // A known auth time that is already too old blocks resuming:
    // linking and unlinking need a recent sign-in, and discovering
    // that mid-action helps nobody. With no readable auth time, the
    // redirect's own report is the proof (as for deletion, #252).
    if (check.authTimeMs !== null && !isAuthTimeRecent(check.authTimeMs, check.now)) {
      return { kind: 'stale-auth', intent };
    }
    return { kind: 'resume', intent, redirectReauthenticated };
  }
  return { kind: 'not-confirmed', intent };
}
