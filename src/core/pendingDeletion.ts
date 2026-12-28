/**
 * Pending account-deletion intent for redirect re-authentication (#252).
 *
 * Google re-authentication before account deletion uses a popup where
 * popups work, but popups are unreliable in an installed iOS PWA, so
 * there (and whenever a popup is blocked or unavailable) the app uses
 * Firebase's redirect flow instead: the page leaves for Google and
 * comes back. The deletion must survive that round trip without ever
 * deleting anything before the re-authentication has succeeded (#249)
 * and without deleting silently on return: the user confirms once
 * more in the app before anything is removed.
 *
 * To bridge the redirect, the intent to delete is persisted locally
 * before leaving. It carries no credentials and no email: only the
 * account uid it belongs to and when it was created and expires. On
 * return the intent is honoured only when the signed-in account is
 * the same one, the intent has not expired, and the account's
 * authentication is recent (the redirect re-authentication itself, or
 * an auth time from after the intent was created). Anything else —
 * cancelled at Google, a different account, an expired intent, an old
 * auth time — clears the intent and deletes nothing.
 */

/** How long a pending-deletion intent stays valid across the redirect. */
export const PENDING_DELETION_TTL_MS = 15 * 60_000;

/**
 * How recent the authentication must be when deletion actually starts.
 * Firebase refuses to delete an Auth user whose sign-in is more than a
 * few minutes old (auth/requires-recent-login, #249), and the subtree
 * is deleted before the Auth user, so discovering staleness at the
 * Auth-user stage would leave a half-deleted account. Four minutes
 * keeps the start of deletion inside Firebase's window; a user who
 * waits longer at the confirmation prompt is asked to start again,
 * with nothing deleted.
 */
export const RECENT_AUTH_WINDOW_MS = 4 * 60_000;

/** Clock-skew allowance between this device and Firebase's auth time. */
const CLOCK_SKEW_MS = 60_000;

export interface PendingDeletionIntent {
  v: 1;
  /** The account this deletion belongs to; never honoured for another. */
  uid: string;
  createdAt: number;
  expiresAt: number;
}

export function createPendingDeletionIntent(uid: string, now: number): PendingDeletionIntent {
  return { v: 1, uid, createdAt: now, expiresAt: now + PENDING_DELETION_TTL_MS };
}

/** Minimal key-value storage seam (production: localStorage). */
export interface PendingDeletionStore {
  load(): PendingDeletionIntent | null;
  save(intent: PendingDeletionIntent): void;
  clear(): void;
}

export const PENDING_DELETION_KEY = 'flashcards.pending-account-deletion.v1';

function parseIntent(raw: string | null): PendingDeletionIntent | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingDeletionIntent>;
    if (
      value.v !== 1 ||
      typeof value.uid !== 'string' ||
      value.uid.length === 0 ||
      typeof value.createdAt !== 'number' ||
      !Number.isFinite(value.createdAt) ||
      typeof value.expiresAt !== 'number' ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= value.createdAt
    ) {
      return null;
    }
    return { v: 1, uid: value.uid, createdAt: value.createdAt, expiresAt: value.expiresAt };
  } catch {
    return null;
  }
}

/**
 * localStorage-backed store. Storage can be unavailable (private
 * browsing, quota); failures are swallowed on save/clear and read as
 * "no intent", which fails safe: the user starts deletion again from
 * Settings and nothing has been deleted.
 */
export function localStoragePendingDeletionStore(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined =
    typeof localStorage !== 'undefined' ? localStorage : undefined,
): PendingDeletionStore {
  return {
    load() {
      if (!storage) return null;
      let raw: string | null = null;
      try {
        raw = storage.getItem(PENDING_DELETION_KEY);
      } catch {
        return null;
      }
      const intent = parseIntent(raw);
      if (raw !== null && intent === null) {
        // Malformed or from an older shape: drop it rather than
        // re-reading it on every load.
        try {
          storage.removeItem(PENDING_DELETION_KEY);
        } catch {
          /* nothing else to do */
        }
      }
      return intent;
    },
    save(intent) {
      try {
        storage?.setItem(PENDING_DELETION_KEY, JSON.stringify(intent));
      } catch {
        /* the redirect still happens; without an intent the return
           simply does not offer to resume, and nothing is deleted */
      }
    },
    clear() {
      try {
        storage?.removeItem(PENDING_DELETION_KEY);
      } catch {
        /* expiry bounds a leftover intent */
      }
    },
  };
}

export type PendingDeletionOutcome =
  /** No intent was stored. */
  | { kind: 'none' }
  /** Same account, unexpired, recently re-authenticated: ask the user to confirm. */
  | { kind: 'resume'; intent: PendingDeletionIntent; redirectReauthenticated: boolean }
  /** The intent outlived its TTL. */
  | { kind: 'expired' }
  /** A different account (or none) is signed in now. */
  | { kind: 'wrong-account' }
  /** The redirect itself reported an error (cancelled, mismatch, …). */
  | { kind: 'redirect-error'; error: string }
  /** Back without a fresh authentication: cancelled or abandoned at Google. */
  | { kind: 'not-confirmed' }
  /** Re-authenticated, but too long ago to delete safely now. */
  | { kind: 'stale-auth' };

export interface PendingDeletionCheck {
  intent: PendingDeletionIntent | null;
  /** Uid of the account signed in on return, if any. */
  uid: string | null;
  /** Firebase auth time (ms since epoch) of the signed-in account, if known. */
  authTimeMs: number | null;
  /** True when the redirect that just returned was a successful re-authentication of this account. */
  redirectReauthenticated?: boolean;
  /** Friendly message when the redirect that just returned failed. */
  redirectError?: string | null;
  now: number;
}

/**
 * True when `authTimeMs` proves a re-authentication for this intent:
 * authenticated at or after the intent was created (within clock
 * skew) and still inside the recent-auth window.
 */
export function isAuthRecentForIntent(
  intent: PendingDeletionIntent,
  authTimeMs: number | null,
  now: number,
): boolean {
  if (authTimeMs === null || !Number.isFinite(authTimeMs)) return false;
  if (authTimeMs < intent.createdAt - CLOCK_SKEW_MS) return false;
  return isAuthTimeRecent(authTimeMs, now);
}

/**
 * True when the authentication is inside the recent-auth window,
 * regardless of the intent's creation time. Used when Firebase
 * itself reported that this load's redirect re-authenticated the
 * account: that report is the proof, and ordering it against a
 * device-clock timestamp would only add clock-skew failures.
 */
export function isAuthTimeRecent(authTimeMs: number | null, now: number): boolean {
  if (authTimeMs === null || !Number.isFinite(authTimeMs)) return false;
  const age = now - authTimeMs;
  return age <= RECENT_AUTH_WINDOW_MS && age >= -CLOCK_SKEW_MS;
}

/**
 * Decides what a stored intent means on return. Pure: the caller
 * clears the intent for every outcome except 'resume' (which keeps it
 * until the user confirms or cancels) and shows the matching notice.
 * Nothing here deletes anything.
 */
export function evaluatePendingDeletion(check: PendingDeletionCheck): PendingDeletionOutcome {
  const { intent, uid, authTimeMs, now } = check;
  if (!intent) return { kind: 'none' };
  if (now > intent.expiresAt) return { kind: 'expired' };
  if (check.redirectError) return { kind: 'redirect-error', error: check.redirectError };
  if (!uid || uid !== intent.uid) return { kind: 'wrong-account' };
  if (check.redirectReauthenticated) {
    // The redirect that just returned re-authenticated this account.
    // A known auth time that is already too old still blocks resume:
    // deletion must start inside Firebase's recent-login window.
    if (authTimeMs !== null && !isAuthTimeRecent(authTimeMs, now)) {
      return { kind: 'stale-auth' };
    }
    return { kind: 'resume', intent, redirectReauthenticated: true };
  }
  if (isAuthRecentForIntent(intent, authTimeMs, now)) {
    return { kind: 'resume', intent, redirectReauthenticated: false };
  }
  if (authTimeMs !== null && authTimeMs >= intent.createdAt - CLOCK_SKEW_MS) {
    // Authenticated after the intent was created, but not recently
    // enough any more (the app sat at the prompt, or was reopened
    // later). Starting again is safe; resuming is not.
    return { kind: 'stale-auth' };
  }
  return { kind: 'not-confirmed' };
}
