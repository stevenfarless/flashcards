/**
 * Auth provider abstraction (issue #33, FIREBASE_SYNC_DESIGN.md §12).
 *
 * The session manager talks to this interface, never to the Firebase SDK
 * directly, so per-account lifecycle logic is testable with a fake provider
 * and the SDK itself is only loaded when Firebase is configured (see
 * src/firebase.ts). Only Firebase Auth is implemented; Firestore transport
 * is issue #34 and must not be added here.
 */
import type { Auth, User } from 'firebase/auth';
import { getFirebaseAuth, isFirebaseConfigured } from '../firebase';

export interface AuthUser {
  uid: string;
  email: string | null;
  /** Sign-in provider ids ('password', 'google.com'); empty when unknown. */
  providers?: string[];
}

export interface AuthProvider {
  readonly configured: boolean;
  /** Resolves with the signed-in user, if any, once the persisted session is restored. */
  ready(): Promise<AuthUser | null>;
  onAuthStateChanged(cb: (user: AuthUser | null) => void): () => void;
  signInWithEmail(email: string, password: string): Promise<AuthUser>;
  signUpWithEmail(email: string, password: string): Promise<AuthUser>;
  /**
   * Sends Firebase's password-reset email (#276). Resolves when Firebase
   * accepts the request; rejects with Firebase's error otherwise —
   * including auth/user-not-found when the project's email-enumeration
   * protection is off. The session maps that one code to the same
   * neutral confirmation as success, so the UI never reveals whether an
   * account exists. No action-code settings are passed: the link in the
   * email lands on Firebase's hosted reset page, using the project's
   * default template and action URL.
   */
  sendPasswordReset(email: string): Promise<void>;
  /**
   * Starts the Google redirect flow. The page navigates away; the signed-in
   * user arrives via onAuthStateChanged after the redirect returns.
   * Redirect (not popup) is used because popups are unreliable in an
   * installed iOS PWA.
   */
  signInWithGoogle(): Promise<void>;
  signOut(): Promise<void>;
  /**
   * Sets a new password on the signed-in account (#277). Firebase
   * requires a recent sign-in for this, so the caller re-authenticates
   * with the current password first (reauthenticate below); a stale
   * session rejects with auth/requires-recent-login and the password
   * is unchanged. Only meaningful for accounts that already have a
   * password provider: calling this on a Google-only account would
   * add a password to it, which is account linking (linkPassword
   * below, #280), so the session refuses that case before reaching
   * here. The current
   * session stays signed in.
   */
  updatePassword(newPassword: string): Promise<void>;
  /**
   * Starts an email-address change for the signed-in account (#278):
   * Firebase sends a verification link to the new address and the
   * account's email changes only when that link is opened
   * (verifyBeforeUpdateEmail). updateEmail is not used: with email
   * enumeration protection enabled — the default for current Firebase
   * projects — Firebase rejects it, and an unverified change would
   * also let a hijacked session move the account to an address the
   * owner does not control. Until verification the old address stays
   * the account email, the uid (and so sync and the local database)
   * is unchanged, and the session stays signed in. Firebase requires
   * a recent sign-in, so the caller re-authenticates with the current
   * password first; a stale session rejects with
   * auth/requires-recent-login and nothing is sent.
   *
   * Enumeration protection also removes the error when the new
   * address already belongs to another account: the call resolves
   * and no verification email is sent. Callers must therefore word
   * success conditionally instead of promising the email arrived.
   * With protection off, that case rejects with
   * auth/email-already-in-use instead.
   */
  verifyBeforeUpdateEmail(newEmail: string): Promise<void>;
  /**
   * Re-authenticates the signed-in user so a sensitive operation that
   * follows (account deletion, password or email change) satisfies Firebase's
   * recent-login requirement. Password accounts pass the password
   * the user just typed; Google accounts re-authenticate through
   * Google. Rejects
   * without changing anything when the credential is wrong or the
   * flow is dismissed, so callers can run this before any destructive
   * step and abort cleanly (#249).
   */
  reauthenticate(password?: string): Promise<void>;
  /**
   * Re-authenticates the signed-in Google account through a full-page
   * redirect (#252). The page navigates away to Google and returns;
   * the result arrives through checkRedirect() on the next load. Used
   * where popups are unreliable (installed iOS PWA) or after a popup
   * was blocked. The caller persists any state it needs across the
   * round trip before calling this.
   */
  reauthenticateWithGoogleRedirect(): Promise<void>;
  /**
   * When the signed-in account last authenticated (ms since epoch),
   * from the ID token's auth_time, or null when signed out or the
   * token cannot be read. Account deletion uses this to prove the
   * redirect re-authentication is still inside Firebase's
   * recent-login window before deleting anything (#249, #252).
   */
  lastAuthTime(): Promise<number | null>;
  /**
   * The signed-in account's last authentication proof from the ID
   * token: when it authenticated (auth_time) and which provider it
   * authenticated with (the firebase.sign_in_provider claim, e.g.
   * 'google.com' or 'password'). Either field is null when signed
   * out or the token cannot be read. Removing the password after a
   * Google redirect (#280) needs the provider, not just the time:
   * a recent password sign-in must not stand in for proving the
   * Google method that remains.
   */
  lastAuthProof(): Promise<AuthProof>;
  /**
   * Re-authenticates the signed-in account with Google through a
   * popup, whichever providers it has (#280). Used before adding a
   * password to a Google account and before removing the password
   * from an account that keeps Google, where the point is to prove
   * the Google method works. reauthenticate() above prefers the
   * password when one exists, which would prove the wrong method
   * for the removal case.
   */
  reauthenticateWithGoogle(): Promise<void>;
  /**
   * Links Google sign-in to the signed-in account through a popup
   * (linkWithPopup, #280) and resolves with the updated user. The
   * caller re-authenticates first. Rejects with
   * auth/credential-already-in-use when that Google identity already
   * belongs to a different account — nothing is linked and the two
   * accounts are not merged — and with auth/provider-already-linked
   * when Google is already on this account. The uid does not change,
   * so the collection and sync are untouched.
   */
  linkGoogleWithPopup(): Promise<AuthUser>;
  /**
   * Links Google sign-in through a full-page redirect
   * (linkWithRedirect, #280). The page navigates away to Google and
   * returns; the outcome arrives through checkRedirect() on the next
   * load (operationType 'link', or an error such as
   * auth/credential-already-in-use). Used where popups are
   * unreliable (installed iOS PWA) or after a popup was blocked. The
   * caller persists any state it needs across the round trip first.
   */
  linkGoogleWithRedirect(): Promise<void>;
  /**
   * Adds email/password sign-in to the signed-in account
   * (linkWithCredential with an EmailAuthProvider credential for the
   * account's own email address, #280) and resolves with the updated
   * user. The email is the account's, never a typed-in address, so
   * the password sign-in the user gains is for the address Settings
   * already shows. The caller re-authenticates first. Rejects with
   * auth/credential-already-in-use or auth/email-already-in-use when
   * that address's password credential belongs to a different
   * account; nothing is linked and nothing is merged.
   */
  linkPassword(newPassword: string): Promise<AuthUser>;
  /**
   * Removes one sign-in provider from the signed-in account
   * (unlink, #280) and resolves with the updated user. The caller
   * re-authenticates with the method that remains first and refuses
   * to remove the last method; this is the bare SDK call. The uid
   * does not change.
   */
  unlinkProvider(providerId: string): Promise<AuthUser>;
  /**
   * Permanently deletes the signed-in Auth user (issue #35). Firebase
   * requires a recent sign-in for this; an old session rejects with
   * auth/requires-recent-login and the caller must ask the user to sign
   * in again first. Deleting the user also signs them out.
   */
  deleteUser(): Promise<void>;
  /**
   * The outcome of a completed Google redirect, if this load followed
   * one: a friendly error, or which operation finished (sign-in or
   * re-authentication) and for which account.
   */
  checkRedirect(): Promise<RedirectOutcome>;
}

/** Last authentication proof from the ID token; see lastAuthProof. */
export interface AuthProof {
  authTimeMs: number | null;
  signInProvider: string | null;
}

export interface RedirectOutcome {
  /** Friendly message when the redirect failed; null otherwise. */
  error: string | null;
  /** Firebase error code when the redirect failed; null otherwise. */
  errorCode: string | null;
  /** 'signIn' | 'reauthenticate' | 'link' when a redirect completed. */
  operationType: string | null;
  /** Uid the completed redirect authenticated, if any. */
  uid: string | null;
}

export const NO_REDIRECT: RedirectOutcome = { error: null, errorCode: null, operationType: null, uid: null };

export function toAuthUser(user: User): AuthUser {
  return { uid: user.uid, email: user.email, providers: user.providerData.map((p) => p.providerId) };
}

/** Firebase error codes mapped to plain-language messages. */
export function friendlyAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-credential':
      return 'Wrong email or password.';
    case 'auth/user-not-found':
      return 'No account exists for that email.';
    case 'auth/wrong-password':
      return 'Wrong password.';
    case 'auth/email-already-in-use':
      return 'An account already exists for that email. Sign in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/invalid-email':
      return 'That email address does not look valid.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return 'The Google window was closed before finishing. Nothing was changed.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists for that email with a different sign-in method. Sign in with that method, then add this one in Settings under Account.';
    case 'auth/credential-already-in-use':
      return 'That sign-in method already belongs to a different account. Nothing was changed, and the two accounts were not merged.';
    case 'auth/provider-already-linked':
      return 'That sign-in method is already added to this account.';
    case 'auth/no-such-provider':
      return 'That sign-in method is not on this account.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes and try again.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled for the app yet.';
    case 'auth/requires-recent-login':
      // Shared by account deletion, password change (#277), and
      // email change (#278), so this must not name any operation.
      return 'For security, sign in again, then try again.';
    case 'auth/popup-blocked':
      return 'The Google window was blocked, so nothing was changed.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'Google confirmation is not supported in this browser view, so nothing was changed.';
    case 'auth/user-mismatch':
      return 'That sign-in was for a different account. Nothing was changed.';
    default:
      return (err as Error)?.message ?? 'Sign-in failed.';
  }
}

export class FirebaseAuthProvider implements AuthProvider {
  readonly configured = isFirebaseConfigured();

  private auth: Auth | null = null;
  private redirectChecked = false;

  private async getAuth(): Promise<Auth> {
    if (!this.auth) this.auth = await getFirebaseAuth();
    return this.auth;
  }

  async ready(): Promise<AuthUser | null> {
    const auth = await this.getAuth();
    if (auth.currentUser) return toAuthUser(auth.currentUser);
    const { onAuthStateChanged } = await import('firebase/auth');
    return new Promise((resolve) => {
      const off = onAuthStateChanged(auth, (user) => {
        off();
        resolve(user ? toAuthUser(user) : null);
      });
    });
  }

  onAuthStateChanged(cb: (user: AuthUser | null) => void): () => void {
    let off: (() => void) | undefined;
    void this.getAuth().then(async (auth) => {
      const { onAuthStateChanged } = await import('firebase/auth');
      off = onAuthStateChanged(auth, (user) => cb(user ? toAuthUser(user) : null));
    });
    return () => off?.();
  }

  async signInWithEmail(email: string, password: string): Promise<AuthUser> {
    const auth = await this.getAuth();
    const { signInWithEmailAndPassword } = await import('firebase/auth');
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return toAuthUser(cred.user);
  }

  async signUpWithEmail(email: string, password: string): Promise<AuthUser> {
    const auth = await this.getAuth();
    const { createUserWithEmailAndPassword } = await import('firebase/auth');
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    return toAuthUser(cred.user);
  }

  async sendPasswordReset(email: string): Promise<void> {
    const auth = await this.getAuth();
    const { sendPasswordResetEmail } = await import('firebase/auth');
    await sendPasswordResetEmail(auth, email);
  }

  async signInWithGoogle(): Promise<void> {
    const auth = await this.getAuth();
    const { GoogleAuthProvider, signInWithRedirect } = await import('firebase/auth');
    await signInWithRedirect(auth, new GoogleAuthProvider());
  }

  async signOut(): Promise<void> {
    const auth = await this.getAuth();
    const { signOut } = await import('firebase/auth');
    await signOut(auth);
  }

  async updatePassword(newPassword: string): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { updatePassword } = await import('firebase/auth');
    await updatePassword(user, newPassword);
  }

  async verifyBeforeUpdateEmail(newEmail: string): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { verifyBeforeUpdateEmail } = await import('firebase/auth');
    // No action-code settings: the verification link lands on
    // Firebase's hosted page, as with password reset (#276).
    await verifyBeforeUpdateEmail(user, newEmail);
  }

  async reauthenticate(password?: string): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const providers = user.providerData.map((p) => p.providerId);
    if (providers.includes('password')) {
      if (!user.email) throw new Error('This account has no email address to re-authenticate with');
      if (!password) throw new Error('Enter your current password to confirm');
      const { EmailAuthProvider, reauthenticateWithCredential } = await import('firebase/auth');
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      return;
    }
    if (providers.includes('google.com')) {
      // Popup where popups work. The session sends installed-iOS
      // users straight to the redirect flow instead, and falls back
      // to it when this popup is blocked or unavailable (#252); a
      // dismissed popup rejects here and deletes nothing.
      const { GoogleAuthProvider, reauthenticateWithPopup } = await import('firebase/auth');
      await reauthenticateWithPopup(user, new GoogleAuthProvider());
      return;
    }
    throw new Error('Sign out, sign in again, then try again.');
  }

  async reauthenticateWithGoogleRedirect(): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { GoogleAuthProvider, reauthenticateWithRedirect } = await import('firebase/auth');
    await reauthenticateWithRedirect(user, new GoogleAuthProvider());
  }

  async lastAuthTime(): Promise<number | null> {
    return (await this.lastAuthProof()).authTimeMs;
  }

  async lastAuthProof(): Promise<AuthProof> {
    try {
      const auth = await this.getAuth();
      const user = auth.currentUser;
      if (!user) return { authTimeMs: null, signInProvider: null };
      const result = await user.getIdTokenResult();
      const ms = Date.parse(result.authTime);
      const firebase = result.claims.firebase as { sign_in_provider?: unknown } | undefined;
      return {
        authTimeMs: Number.isFinite(ms) ? ms : null,
        signInProvider:
          typeof firebase?.sign_in_provider === 'string' ? firebase.sign_in_provider : null,
      };
    } catch {
      return { authTimeMs: null, signInProvider: null };
    }
  }

  async reauthenticateWithGoogle(): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { GoogleAuthProvider, reauthenticateWithPopup } = await import('firebase/auth');
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
  }

  async linkGoogleWithPopup(): Promise<AuthUser> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { GoogleAuthProvider, linkWithPopup } = await import('firebase/auth');
    const cred = await linkWithPopup(user, new GoogleAuthProvider());
    return toAuthUser(cred.user);
  }

  async linkGoogleWithRedirect(): Promise<void> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { GoogleAuthProvider, linkWithRedirect } = await import('firebase/auth');
    await linkWithRedirect(user, new GoogleAuthProvider());
  }

  async linkPassword(newPassword: string): Promise<AuthUser> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    if (!user.email) throw new Error('This account has no email address to add a password for');
    const { EmailAuthProvider, linkWithCredential } = await import('firebase/auth');
    const cred = await linkWithCredential(
      user,
      EmailAuthProvider.credential(user.email, newPassword),
    );
    return toAuthUser(cred.user);
  }

  async unlinkProvider(providerId: string): Promise<AuthUser> {
    const auth = await this.getAuth();
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    const { unlink } = await import('firebase/auth');
    return toAuthUser(await unlink(user, providerId));
  }

  async deleteUser(): Promise<void> {
    const auth = await this.getAuth();
    const { deleteUser } = await import('firebase/auth');
    const user = auth.currentUser;
    if (!user) throw new Error('No account is signed in');
    await deleteUser(user);
  }

  async checkRedirect(): Promise<RedirectOutcome> {
    if (this.redirectChecked) return NO_REDIRECT;
    this.redirectChecked = true;
    try {
      const auth = await this.getAuth();
      const { getRedirectResult } = await import('firebase/auth');
      const result = await getRedirectResult(auth);
      if (!result) return NO_REDIRECT;
      return {
        error: null,
        errorCode: null,
        operationType: result.operationType,
        uid: result.user.uid,
      };
    } catch (err) {
      return {
        error: friendlyAuthError(err),
        errorCode: (err as { code?: string })?.code ?? null,
        operationType: null,
        uid: null,
      };
    }
  }
}

/** The Firebase provider when configured, otherwise null (local-only mode). */
export function createAuthProvider(): AuthProvider | null {
  return isFirebaseConfigured() ? new FirebaseAuthProvider() : null;
}
