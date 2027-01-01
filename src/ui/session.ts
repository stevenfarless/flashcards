/**
 * Per-account session lifecycle (issue #33, FIREBASE_SYNC_DESIGN.md §12).
 *
 * Owns the current Collection and sync client and swaps them on sign-in,
 * sign-out, and account switch. Invariants:
 *
 * - Exactly one account's collection is open at a time. Teardown (stop the
 *   sync client, flush, dispose in-memory state, close the database) always
 *   runs before the next account's database is opened, so the UI can never
 *   show a frame of the previous account's decks.
 * - Each account gets its own IndexedDB database (`anki-web-{uid-hash}`);
 *   local-only mode uses the legacy `anki-web` database.
 * - The pre-auth local collection is claimed by the first account to sign
 *   in on the device: its rows are copied into that account's database
 *   (once, tracked in the device-level meta store) and the legacy database
 *   is left untouched as a backup. After that, local-only mode is a
 *   separate collection; edits made there do not move into any account.
 *   Nothing is ever deleted by sign-in or sign-out.
 * - A sign-out whose flush fails aborts instead of discarding unflushed
 *   changes: the old collection stays current and the caller reports it.
 * - Startup remembers the last explicit choice (#341): a guest who chose
 *   "Continue without an account" relaunches into their decks, while a
 *   device that last signed in, signed out, or asked for the sign-in
 *   screen relaunches there. Devices with no recorded choice adopt an
 *   existing local collection with real content as a returning guest.
 * - Account deletion (deleteAccount, issue #35) is the only operation
 *   that deletes an account's database or its Firestore subtree. It is
 *   staged: re-authenticate first (before anything destructive, #249),
 *   then subtree, then the Auth user, then the local database.
 *   A failure before the Auth user is deleted aborts with the account
 *   signed in and its local data intact; a failure in the last stage
 *   still ends signed-out, since the account is already gone remotely.
 *   Google accounts re-authenticate by popup where popups work and by
 *   redirect in the installed iOS app or when a popup is blocked
 *   (#252): the redirect persists a pending-deletion intent (no
 *   credentials) and, on return, deletion resumes only after the user
 *   confirms again in the app — never silently on load.
 *
 * The module-level `col` / `syncClient` bindings are live: UI code keeps
 * importing them from here (via src/ui/state.ts) and always sees the
 * current account's objects. Tests construct their own AccountSession with
 * injected fakes and use its own accessors instead.
 */
import { Collection, DEFAULT_CONFIG_ID, DEFAULT_DECK_ID } from '../core/collection';
import { IdbPersistence, MemoryPersistence, STORES, type Persistence, type StoreName } from '../core/db';
import { LEGACY_DB_NAME, accountDbName, deleteIndexedDatabase, isValidEmail, passwordError } from '../core/accounts';
import { deviceMeta, type DeviceMetaLike, type StartupMode } from '../core/deviceMeta';
import {
  createAuthProvider,
  friendlyAuthError,
  NO_REDIRECT,
  type AuthProvider,
  type AuthUser,
  type RedirectOutcome,
} from '../core/auth';
import {
  createPendingDeletionIntent,
  evaluatePendingDeletion,
  isAuthRecentForIntent,
  isAuthTimeRecent,
  localStoragePendingDeletionStore,
  type PendingDeletionIntent,
  type PendingDeletionStore,
} from '../core/pendingDeletion';
import {
  createPendingLinkIntent,
  evaluatePendingLink,
  hasGoogleAuthProof,
  localStoragePendingLinkStore,
  type PendingLinkAction,
  type PendingLinkIntent,
  type PendingLinkStore,
} from '../core/pendingLink';
import { builtinNotetypes } from '../core/notetypes';
import { isStandaloneIos } from './install';
import { LocalSyncClient, type SyncClientLike } from '../sync/client';
import { FirestoreSyncClient } from '../sync/firestoreTransport';
import { isFirebaseConfigured } from '../firebase';

export type SessionStatus = 'loading' | 'local' | 'signed-in' | 'signed-out';

export interface SessionSnapshot {
  status: SessionStatus;
  user: AuthUser | null;
  col: Collection;
  /** A sign-in error to surface on the auth screen (e.g. a failed Google redirect). */
  authError: string | null;
  /**
   * A redirect re-authentication for account deletion completed and
   * is waiting for the user to confirm deletion in the app (#252).
   * Nothing has been deleted yet; the UI must ask, never auto-delete.
   */
  pendingDeletion: { uid: string; email: string | null } | null;
  /** Why a pending deletion did not resume, to show once and dismiss. */
  deletionNotice: string | null;
  /**
   * A redirect re-authentication for a sign-in-method change (#280)
   * completed and is waiting for the user to finish in the app:
   * enter the new password ('add-password', never persisted across
   * the redirect) or confirm removing the password
   * ('unlink-password'). Nothing has changed yet.
   */
  pendingLink: { action: PendingLinkAction; uid: string; email: string | null } | null;
  /** Outcome of a sign-in-method redirect, to show once and dismiss. */
  linkNotice: string | null;
}

export interface SessionDeps {
  authProvider?: AuthProvider | null;
  deviceMetaStore?: DeviceMetaLike;
  /** Creates persistence for a named IndexedDB database (production: IdbPersistence). */
  createPersistence?: (dbName: string) => Persistence;
  /** Creates the sync client for a session (test seam; production default is Firestore for a signed-in account when configured, local-only otherwise). */
  createSyncClient?: (col: Collection, user: AuthUser | null) => SyncClientLike;
  /** Deletes a named IndexedDB database (test seam; production default deletes it for real). */
  deletePersistence?: (dbName: string) => Promise<void>;
  /** Called whenever the current collection (and its sync client) changes. */
  onReplace?: (col: Collection, client: SyncClientLike) => void;
  /** Persists the pending-deletion intent across the Google redirect (test seam; production: localStorage). */
  pendingDeletionStore?: PendingDeletionStore;
  /** Persists the pending sign-in-method intent across a Google redirect (test seam; production: localStorage). */
  pendingLinkStore?: PendingLinkStore;
  /** Clock for intent creation/expiry and auth recency (test seam). */
  now?: () => number;
  /** True when Google re-authentication should skip the popup and redirect (test seam; production: installed iOS app). */
  preferRedirectReauth?: () => boolean;
}

function rowsToPuts(rows: Record<StoreName, unknown[]>): Map<StoreName, Map<IDBValidKey, unknown>> {
  const puts = new Map<StoreName, Map<IDBValidKey, unknown>>();
  for (const store of STORES) {
    const map = new Map<IDBValidKey, unknown>();
    for (const row of rows[store] as Record<string, unknown>[]) {
      const key =
        store === 'media'
          ? (row.name as IDBValidKey)
          : store === 'meta'
            ? (row.key as IDBValidKey)
            : store === 'events'
              ? (row.eventId as IDBValidKey)
              : (row.id as IDBValidKey);
      map.set(key, row);
    }
    puts.set(store, map);
  }
  return puts;
}

export class AccountSession {
  private listeners = new Set<() => void>();
  private authProvider: AuthProvider | null;
  private meta: DeviceMetaLike;
  private createPersistence: (dbName: string) => Persistence;
  private syncClientFactory?: (col: Collection, user: AuthUser | null) => SyncClientLike;
  private deletePersistence: (dbName: string) => Promise<void>;
  private onReplace: SessionDeps['onReplace'];
  private current: SessionSnapshot;
  private syncClientInstance: SyncClientLike;
  private initDone = false;
  private pendingStore: PendingDeletionStore;
  private pendingLinkStore: PendingLinkStore;
  private nowFn: () => number;
  private preferRedirectReauth: () => boolean;
  /** Intent awaiting the user's in-app confirmation after a redirect return. */
  private pendingResume: {
    intent: PendingDeletionIntent;
    email: string | null;
    /** Firebase reported this load's redirect re-authenticated the account. */
    redirectReauthenticated: boolean;
  } | null = null;
  private deletionNoticeState: string | null = null;
  /** Sign-in-method action awaiting the user's in-app finish after a redirect return. */
  private pendingLinkResume: {
    intent: PendingLinkIntent;
    email: string | null;
    redirectReauthenticated: boolean;
  } | null = null;
  private linkNoticeState: string | null = null;
  /** Serialises transitions so a listener event can never interleave with an explicit sign-in/out. */
  private transition: Promise<void> = Promise.resolve();

  constructor(deps: SessionDeps = {}) {
    this.authProvider = deps.authProvider !== undefined ? deps.authProvider : createAuthProvider();
    this.meta = deps.deviceMetaStore ?? deviceMeta;
    this.createPersistence = deps.createPersistence ?? ((name) => new IdbPersistence(name));
    this.syncClientFactory = deps.createSyncClient;
    this.deletePersistence = deps.deletePersistence ?? deleteIndexedDatabase;
    this.onReplace = deps.onReplace;
    this.pendingStore = deps.pendingDeletionStore ?? localStoragePendingDeletionStore();
    this.pendingLinkStore = deps.pendingLinkStore ?? localStoragePendingLinkStore();
    this.nowFn = deps.now ?? (() => Date.now());
    this.preferRedirectReauth = deps.preferRedirectReauth ?? isStandaloneIos;
    const placeholder = new Collection(new MemoryPersistence());
    this.current = {
      status: 'loading',
      user: null,
      col: placeholder,
      authError: null,
      pendingDeletion: null,
      deletionNotice: null,
      pendingLink: null,
      linkNotice: null,
    };
    this.syncClientInstance = new LocalSyncClient();
  }

  get snapshot(): SessionSnapshot {
    return this.current;
  }

  get col(): Collection {
    return this.current.col;
  }

  get user(): AuthUser | null {
    return this.current.user;
  }

  get status(): SessionStatus {
    return this.current.status;
  }

  get syncClient(): SyncClientLike {
    return this.syncClientInstance;
  }

  /** True when Firebase Auth is configured and sign-in is available. */
  get authConfigured(): boolean {
    return this.authProvider?.configured ?? false;
  }

  getKnownAccounts() {
    return this.meta.getKnownAccounts();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  /** Re-publishes the snapshot after pending-deletion/link state changed. */
  private refreshSnapshot(): void {
    this.current = {
      ...this.current,
      pendingDeletion: this.pendingResume
        ? { uid: this.pendingResume.intent.uid, email: this.pendingResume.email }
        : null,
      deletionNotice: this.deletionNoticeState,
      pendingLink: this.pendingLinkResume
        ? {
            action: this.pendingLinkResume.intent.action,
            uid: this.pendingLinkResume.intent.uid,
            email: this.pendingLinkResume.email,
          }
        : null,
      linkNotice: this.linkNoticeState,
    };
    this.emit();
  }

  /** Drops any stored intent and any waiting confirmation. Deletes nothing. */
  private clearPendingDeletion(): void {
    this.pendingStore.clear();
    this.pendingResume = null;
  }

  /** An intent belongs to one account; another account signing in abandons it. */
  private clearPendingDeletionForOther(uid: string | null): void {
    const intent = this.pendingStore.load();
    if (intent && intent.uid !== uid) this.clearPendingDeletion();
    if (this.pendingResume && this.pendingResume.intent.uid !== uid) this.pendingResume = null;
  }

  /** Drops any stored sign-in-method intent and waiting finish. Changes nothing. */
  private clearPendingLink(): void {
    this.pendingLinkStore.clear();
    this.pendingLinkResume = null;
  }

  private clearPendingLinkForOther(uid: string | null): void {
    const intent = this.pendingLinkStore.load();
    if (intent && intent.uid !== uid) this.clearPendingLink();
    if (this.pendingLinkResume && this.pendingLinkResume.intent.uid !== uid) {
      this.pendingLinkResume = null;
    }
  }

  private replace(
    snapshot: Omit<SessionSnapshot, 'pendingDeletion' | 'deletionNotice' | 'pendingLink' | 'linkNotice'>,
  ): void {
    this.current = {
      ...snapshot,
      pendingDeletion: this.pendingResume
        ? { uid: this.pendingResume.intent.uid, email: this.pendingResume.email }
        : null,
      deletionNotice: this.deletionNoticeState,
      pendingLink: this.pendingLinkResume
        ? {
            action: this.pendingLinkResume.intent.action,
            uid: this.pendingLinkResume.intent.uid,
            email: this.pendingLinkResume.email,
          }
        : null,
      linkNotice: this.linkNoticeState,
    };
    // A signed-in account with Firebase configured syncs through Firestore
    // (issue #34), the only sync transport. Every other session — guest,
    // local-only, signed-out placeholder — gets the local-only client,
    // which never touches the network.
    this.syncClientInstance =
      this.syncClientFactory?.(snapshot.col, snapshot.user) ??
      (snapshot.user && isFirebaseConfigured()
        ? new FirestoreSyncClient(snapshot.col, snapshot.user.uid)
        : new LocalSyncClient());
    this.onReplace?.(snapshot.col, this.syncClientInstance);
    this.emit();
  }

  private async runTransition(fn: () => Promise<void>): Promise<void> {
    const p = this.transition.then(fn);
    this.transition = p.catch(() => {});
    await p;
  }

  /**
   * Opens the right collection for the current state: the restored account,
   * local-only mode, or the sign-in screen. Called once by main.tsx.
   */
  async init(): Promise<void> {
    if (this.initDone) return;
    this.initDone = true;
    const provider = this.authProvider;
    if (!provider || !provider.configured) {
      await this.runTransition(() => this.openLocalInner());
      return;
    }
    let redirect: RedirectOutcome = NO_REDIRECT;
    try {
      redirect = await provider.checkRedirect();
    } catch {
      redirect = NO_REDIRECT;
    }
    let redirectError = redirect.error;
    let user: AuthUser | null = null;
    try {
      user = await provider.ready();
    } catch (err) {
      redirectError = friendlyAuthError(err);
    }
    // A stored deletion intent explains a redirect error in deletion
    // terms (the notice below); showing the bare sign-in error on the
    // auth screen as well would say the same thing twice.
    const hasIntent = this.pendingStore.load() !== null;
    const hasLinkIntent = this.pendingLinkStore.load() !== null;
    if (user) {
      await this.runTransition(() => this.openAccountInner(user));
    } else if (!redirectError && !hasIntent && !hasLinkIntent) {
      // Returning guest (#341): no session is active, but this device
      // last chose local-only mode — or, on a device with no recorded
      // choice, a local collection with real content already exists.
      // Land on those decks instead of a sign-in wall. A redirect
      // error or a pending deletion/link intent keeps the sign-in
      // screen, where that outcome is explained.
      const startupLocal = await this.startupLocalChoice();
      if (startupLocal !== undefined) {
        await this.runTransition(() => this.openLocalInner(startupLocal ?? undefined));
        await this.rememberStartupMode('local');
      } else {
        await this.openSignedOut(redirectError);
      }
    } else {
      await this.openSignedOut(hasIntent || hasLinkIntent ? null : redirectError);
    }
    // If this load is the return from a deletion re-authentication
    // redirect, decide whether deletion may resume. This only ever
    // arms the in-app confirmation prompt or explains why not; it
    // deletes nothing (#252).
    if (hasIntent) await this.evaluatePendingDeletionOnReturn(redirect, user);
    // Same for a sign-in-method redirect (#280): report a completed
    // Google link, arm the in-app finish for add/remove-password, or
    // explain why nothing changed. Runs even without an intent so a
    // link outcome is never dropped silently when signed in.
    await this.evaluatePendingLinkOnReturn(redirect, user);
    provider.onAuthStateChanged((u) => void this.handleAuthChange(u));
  }

  async signInWithEmail(email: string, password: string): Promise<AuthUser> {
    const provider = this.requireProvider();
    const user = await provider.signInWithEmail(email.trim(), password);
    this.clearPendingDeletionForOther(user.uid);
    this.clearPendingLinkForOther(user.uid);
    await this.runTransition(() => this.openAccountInner(user));
    return user;
  }

  async signUpWithEmail(email: string, password: string): Promise<AuthUser> {
    const provider = this.requireProvider();
    const user = await provider.signUpWithEmail(email.trim(), password);
    this.clearPendingDeletionForOther(user.uid);
    this.clearPendingLinkForOther(user.uid);
    await this.runTransition(() => this.openAccountInner(user));
    return user;
  }

  /**
   * Requests a password-reset email for an address (#276). Resolves
   * both when Firebase accepts the request and when it reports that no
   * account exists for the address (auth/user-not-found, returned only
   * when the project's email-enumeration protection is off): the caller
   * shows one neutral confirmation either way, so the flow never
   * reveals whether an account exists. Every other failure — network,
   * rate limiting, a malformed address Firebase rejects — propagates
   * so the caller can say the email was not sent. Signed-out state is
   * untouched; following the emailed link and choosing a new password
   * happens on Firebase's hosted page, then the user signs in here.
   */
  async requestPasswordReset(email: string): Promise<void> {
    try {
      await this.requireProvider().sendPasswordReset(email.trim());
    } catch (e) {
      if ((e as { code?: string })?.code === 'auth/user-not-found') return;
      throw e;
    }
  }

  /**
   * Changes the signed-in account's password (#277). Re-authenticates
   * with the current password first — Firebase requires a recent
   * sign-in for updatePassword, and a wrong current password must
   * abort with nothing changed — then sets the new password. The
   * session, collection, and sync client are untouched, so the user
   * stays signed in on this device; other devices' refresh tokens
   * are invalidated by the change and they sign in again with the
   * new password.
   *
   * Only accounts that already have a password provider can change a
   * password here. A Google-only account has no password to change,
   * and updatePassword would silently add one — that is account
   * linking (#280), not this flow — so it is refused with an
   * explanation instead. The new password is held to the same rule
   * as sign-up (passwordError) before any network call.
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const user = this.current.user;
    if (this.current.status !== 'signed-in' || !user) {
      throw new Error('No account is signed in');
    }
    const providers = user.providers ?? [];
    if (!providers.includes('password')) {
      throw new Error(
        providers.includes('google.com')
          ? 'You sign in with Google, so this account has no password to change yet. Add a password under Sign-in methods first.'
          : 'This account has no password to change here. Sign out, sign in again, then try again.',
      );
    }
    if (!currentPassword) throw new Error('Enter your current password.');
    const pwErr = passwordError(newPassword);
    if (pwErr) throw new Error(pwErr);
    if (newPassword === currentPassword) {
      throw new Error('Choose a new password that is different from your current one.');
    }
    const provider = this.requireProvider();
    await provider.reauthenticate(currentPassword);
    await provider.updatePassword(newPassword);
  }

  /**
   * Starts changing the signed-in account's email address (#278).
   * Re-authenticates with the current password first — Firebase
   * requires a recent sign-in for an email change, and a wrong
   * current password must abort with nothing sent — then asks
   * Firebase to send a verification link to the new address
   * (verifyBeforeUpdateEmail). The change completes only when that
   * link is opened: until then the old address remains the account
   * email, so the snapshot, the known-accounts list, the collection,
   * and sync (keyed by the unchanged uid) are deliberately left
   * untouched here. When the verified address later reaches this
   * session — next sign-in, reload, or an auth-state event — the
   * known-accounts list picks it up (openAccountInner).
   *
   * Only accounts that already have a password provider can change
   * their email here. A Google-only account's address is owned by
   * Google, so it is refused with an explanation instead of a flow
   * Firebase would not honour. Note the provider call can resolve
   * without any email being sent when the new address already
   * belongs to another account and email enumeration protection is
   * on; the caller words its confirmation conditionally.
   */
  async changeEmail(currentPassword: string, newEmail: string): Promise<void> {
    const user = this.current.user;
    if (this.current.status !== 'signed-in' || !user) {
      throw new Error('No account is signed in');
    }
    const providers = user.providers ?? [];
    if (!providers.includes('password')) {
      throw new Error(
        providers.includes('google.com')
          ? 'You sign in with Google, so your email address is managed by Google. Change it in your Google account.'
          : 'This account cannot change its email address here. Sign out, sign in again, then try again.',
      );
    }
    if (!currentPassword) throw new Error('Enter your current password.');
    const email = newEmail.trim();
    if (!isValidEmail(email)) throw new Error('Enter a valid email address.');
    if (user.email && email.toLowerCase() === user.email.toLowerCase()) {
      throw new Error('That is already your account email address.');
    }
    const provider = this.requireProvider();
    await provider.reauthenticate(currentPassword);
    await provider.verifyBeforeUpdateEmail(email);
  }

  /**
   * Sign-in methods (#280): link Google to a password account, add a
   * password to a Google account, or remove one method when both are
   * present. Every path re-authenticates first — with the current
   * password, or with Google where Google is the method being kept —
   * so a hijacked or stale session cannot quietly add a credential
   * it controls or remove the owner's way back in. The uid never
   * changes, so the collection, sync client, and local database are
   * untouched; only the snapshot's provider list moves.
   *
   * Google confirmation uses a popup where popups work and a
   * redirect in the installed iOS app or when a popup is blocked
   * (the deletion pattern, #252). Redirect paths persist a pending
   * intent (uid, action, timestamps — never a password) and return
   * { redirecting: true }; on return, evaluatePendingLinkOnReturn
   * reports a completed Google link or arms pendingLink for the user
   * to finish in the app. A method that already belongs to a
   * different account (auth/credential-already-in-use) is refused
   * with nothing changed: accounts are never merged automatically,
   * because each has its own collection and merging them is a data
   * decision no sign-in flow should make silently.
   */
  async linkGoogle(
    currentPassword: string,
  ): Promise<{ redirecting: boolean; user: AuthUser }> {
    const user = this.requireSignedInUser();
    const providers = user.providers ?? [];
    if (providers.includes('google.com')) {
      throw new Error('Google sign-in is already added to this account.');
    }
    if (!providers.includes('password')) {
      throw new Error('Sign out, sign in again, then try adding Google sign-in.');
    }
    if (!currentPassword) throw new Error('Enter your current password.');
    const provider = this.requireProvider();
    await provider.reauthenticate(currentPassword);
    if (this.preferRedirectReauth()) {
      await this.startPendingLinkRedirect('link-google', user, () =>
        provider.linkGoogleWithRedirect(),
      );
      return { redirecting: true, user };
    }
    try {
      const updated = await provider.linkGoogleWithPopup();
      return { redirecting: false, user: await this.applyProviderUpdate(updated) };
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        // The popup could not open at all; the user already asked to
        // add Google and proved the password, so continue the same
        // link by redirect. A dismissed popup is a cancellation and
        // does not fall through to here.
        await this.startPendingLinkRedirect('link-google', user, () =>
          provider.linkGoogleWithRedirect(),
        );
        return { redirecting: true, user };
      }
      throw e;
    }
  }

  /**
   * Adds a password to a Google account (#280), for the account's
   * own email address. Re-authenticates with Google first (popup, or
   * redirect in the installed iOS app / when a popup is blocked).
   * The redirect path cannot carry the new password — it is never
   * persisted — so it returns { redirecting: true } and the user
   * enters the password again on return (resumePendingLink).
   */
  async addPassword(
    newPassword: string,
  ): Promise<{ redirecting: boolean; user: AuthUser }> {
    const user = this.requireSignedInUser();
    const providers = user.providers ?? [];
    if (providers.includes('password')) {
      throw new Error('This account already has a password. Use Change password instead.');
    }
    if (!providers.includes('google.com')) {
      throw new Error('Sign out, sign in again, then try adding a password.');
    }
    if (!user.email) {
      throw new Error('This account has no email address to add a password for.');
    }
    const pwErr = passwordError(newPassword);
    if (pwErr) throw new Error(pwErr);
    const provider = this.requireProvider();
    if (this.preferRedirectReauth()) {
      await this.startPendingLinkRedirect('add-password', user, () =>
        provider.reauthenticateWithGoogleRedirect(),
      );
      return { redirecting: true, user };
    }
    try {
      await provider.reauthenticateWithGoogle();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        await this.startPendingLinkRedirect('add-password', user, () =>
          provider.reauthenticateWithGoogleRedirect(),
        );
        return { redirecting: true, user };
      }
      throw e;
    }
    const updated = await provider.linkPassword(newPassword);
    return { redirecting: false, user: await this.applyProviderUpdate(updated) };
  }

  /**
   * Removes one sign-in method (#280). Guarded so the last method
   * can never be removed, and re-authenticated with the method that
   * remains — password to remove Google, Google to remove the
   * password — which also proves the remaining way in works before
   * the other is taken away. Removing the password in the installed
   * iOS app (or after a blocked popup) re-authenticates by redirect
   * and returns { redirecting: true }; the removal itself runs only
   * after the user confirms again on return.
   */
  async unlinkSignInMethod(
    providerId: 'password' | 'google.com',
    currentPassword?: string,
  ): Promise<{ redirecting: boolean; user: AuthUser }> {
    const user = this.requireSignedInUser();
    const providers = [...new Set(user.providers ?? [])];
    if (!providers.includes(providerId)) {
      throw new Error('That sign-in method is not on this account.');
    }
    if (providers.length <= 1) {
      throw new Error('This is your only sign-in method, so it cannot be removed. Add another method first.');
    }
    const provider = this.requireProvider();
    if (providerId === 'google.com') {
      if (!providers.includes('password')) {
        throw new Error('Add a password first, so you still have a way to sign in.');
      }
      if (!currentPassword) throw new Error('Enter your current password.');
      await provider.reauthenticate(currentPassword);
      const updated = await provider.unlinkProvider('google.com');
      return { redirecting: false, user: await this.applyProviderUpdate(updated) };
    }
    if (!providers.includes('google.com')) {
      throw new Error('Add Google sign-in first, so you still have a way to sign in.');
    }
    if (this.preferRedirectReauth()) {
      await this.startPendingLinkRedirect('unlink-password', user, () =>
        provider.reauthenticateWithGoogleRedirect(),
      );
      return { redirecting: true, user };
    }
    try {
      await provider.reauthenticateWithGoogle();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        await this.startPendingLinkRedirect('unlink-password', user, () =>
          provider.reauthenticateWithGoogleRedirect(),
        );
        return { redirecting: true, user };
      }
      throw e;
    }
    const updated = await provider.unlinkProvider('password');
    return { redirecting: false, user: await this.applyProviderUpdate(updated) };
  }

  /**
   * Finishes a sign-in-method change the user just confirmed in the
   * app after a redirect re-authentication (#280): enters the new
   * password ('add-password') or removes the password
   * ('unlink-password'). Recency is re-checked at this moment; a
   * user who sat at the prompt past Firebase's recent-login window
   * starts again with nothing changed. A failure the user can fix
   * in the prompt (a password Firebase rejects) or retry (network)
   * keeps the pending action; a failure retrying cannot fix clears
   * it and leaves the reason in linkNotice, because clearing the
   * pending action unmounts the prompt and an error held only
   * there would disappear with it.
   */
  async resumePendingLink(newPassword?: string): Promise<{ user: AuthUser }> {
    const pending = this.pendingLinkResume;
    if (!pending) throw new Error('No sign-in method change is waiting to be finished');
    const user = this.current.user;
    const stored = this.pendingLinkStore.load();
    // Terminal: the pending action is cleared, which unmounts the
    // prompt, so the reason goes in linkNotice where it stays on
    // screen until dismissed instead of vanishing with the prompt.
    const fail = (message: string): never => {
      this.clearPendingLink();
      this.linkNoticeState = message;
      this.refreshSnapshot();
      throw new Error(message);
    };
    if (this.current.status !== 'signed-in' || !user || user.uid !== pending.intent.uid) {
      fail('Your sign-in methods were not changed: a different account is signed in now.');
    }
    if (
      !stored ||
      stored.uid !== pending.intent.uid ||
      stored.action !== pending.intent.action ||
      stored.createdAt !== pending.intent.createdAt ||
      (stored.baselineAuthTimeMs ?? null) !== (pending.intent.baselineAuthTimeMs ?? null)
    ) {
      fail('Your sign-in methods were not changed: the pending change is no longer saved. Start again from Settings.');
    }
    if (this.nowFn() > pending.intent.expiresAt) {
      fail('Your sign-in methods were not changed: the Google confirmation expired. Start again from Settings.');
    }
    const proof = await this.requireProvider()
      .lastAuthProof()
      .catch(() => ({ authTimeMs: null, signInProvider: null }));
    const authTimeMs = proof.authTimeMs;
    const recent = pending.redirectReauthenticated
      ? isAuthTimeRecent(authTimeMs, this.nowFn())
      : isAuthRecentForIntent(pending.intent, authTimeMs, this.nowFn());
    // A null auth time here means the token could not be read, not
    // that re-authentication did not happen (the redirect reported
    // it, or it was proven on return); Firebase still enforces its
    // recent-login window on the link/unlink itself.
    if (!recent && authTimeMs !== null) {
      fail('Your sign-in methods were not changed: the Google confirmation is no longer recent enough. Start again from Settings.');
    }
    // Removing the password on the token proof (no redirect report)
    // re-checks that proof at the moment of removal: if the last
    // authentication is no longer the Google one that armed the
    // prompt — a password sign-in since, say — Google is not proven
    // any more and nothing is removed.
    if (
      pending.intent.action === 'unlink-password' &&
      !pending.redirectReauthenticated &&
      authTimeMs !== null &&
      !hasGoogleAuthProof(pending.intent, authTimeMs, proof.signInProvider)
    ) {
      fail('Your sign-in methods were not changed: Google confirmation was not completed. Start again from Settings.');
    }
    const providers = user!.providers ?? [];
    try {
      let updated: AuthUser;
      if (pending.intent.action === 'add-password') {
        if (providers.includes('password')) {
          fail('This account already has a password. Use Change password instead.');
        }
        const pwErr = passwordError(newPassword ?? '');
        if (pwErr) throw new Error(pwErr);
        updated = await this.requireProvider().linkPassword(newPassword!);
      } else if (pending.intent.action === 'unlink-password') {
        if (!providers.includes('password') || !providers.includes('google.com')) {
          fail('Your sign-in methods were not changed: this account no longer has both methods. Check Settings.');
        }
        updated = await this.requireProvider().unlinkProvider('password');
      } else {
        fail('Your sign-in methods were not changed. Start again from Settings.');
      }
      this.clearPendingLink();
      this.linkNoticeState = null;
      let applied: AuthUser;
      try {
        applied = await this.applyProviderUpdate(updated!);
      } catch (e) {
        // The link/unlink itself already ran; publishing its result
        // failed. The pending action is gone, so the reason must
        // outlive the prompt in linkNotice, not vanish with it.
        this.linkNoticeState = friendlyAuthError(e);
        this.refreshSnapshot();
        throw e;
      }
      this.refreshSnapshot();
      return { user: applied };
    } catch (e) {
      const code = (e as { code?: string })?.code;
      // Terminal: retrying from the prompt cannot fix these, so the
      // pending action clears — and the reason moves to linkNotice,
      // which stays on screen after the prompt unmounts. Everything
      // else keeps the pending action and is reported in the prompt
      // itself: a password Firebase rejects (auth/weak-password,
      // or the local password rule above) can be corrected there,
      // and a network failure can be retried inside the window.
      if (
        code === 'auth/requires-recent-login' ||
        code === 'auth/credential-already-in-use' ||
        code === 'auth/email-already-in-use' ||
        code === 'auth/account-exists-with-different-credential' ||
        code === 'auth/provider-already-linked' ||
        code === 'auth/no-such-provider' ||
        code === 'auth/user-mismatch' ||
        code === 'auth/user-not-found' ||
        code === 'auth/user-disabled' ||
        code === 'auth/invalid-email' ||
        code === 'auth/operation-not-allowed'
      ) {
        const friendly = friendlyAuthError(e);
        this.clearPendingLink();
        this.linkNoticeState = /nothing was changed/i.test(friendly)
          ? friendly
          : `Your sign-in methods were not changed: ${friendly.charAt(0).toLowerCase()}${friendly.slice(1)}`;
        this.refreshSnapshot();
      }
      throw e;
    }
  }

  /** Cancels a sign-in-method change waiting to be finished. Changes nothing. */
  cancelPendingLink(): void {
    this.clearPendingLink();
    this.refreshSnapshot();
  }

  /** Dismisses the sign-in-method redirect outcome notice. */
  clearLinkNotice(): void {
    this.linkNoticeState = null;
    this.refreshSnapshot();
  }

  private requireSignedInUser(): AuthUser {
    const user = this.current.user;
    if (this.current.status !== 'signed-in' || !user) {
      throw new Error('No account is signed in');
    }
    return user;
  }

  /**
   * Publishes the provider list Firebase returned after a link or
   * unlink. The uid must be the signed-in account's: anything else
   * would mean the operation landed on a different account, and the
   * open collection must never follow it.
   */
  private async applyProviderUpdate(updated: AuthUser): Promise<AuthUser> {
    const user = this.requireSignedInUser();
    if (updated.uid !== user.uid) {
      throw new Error('That sign-in change was for a different account. Nothing was changed here.');
    }
    await this.meta.recordAccount(updated.uid, updated.email);
    this.current = { ...this.current, user: updated };
    this.emit();
    return updated;
  }

  /**
   * Persists the pending intent, then leaves for Google. If the
   * intent cannot be persisted the return would have no context, so
   * fail here instead, with nothing changed.
   */
  private async startPendingLinkRedirect(
    action: PendingLinkAction,
    user: AuthUser,
    start: () => Promise<void>,
  ): Promise<void> {
    // One pending redirect at a time: a sign-in-method change
    // supersedes any pending deletion, and vice versa.
    this.clearPendingDeletion();
    // Removing the password must prove Google on return, so capture
    // the auth time before leaving: afterwards, only a Google
    // authentication newer than this baseline (or Firebase's own
    // redirect report) counts. An unreadable baseline stays null
    // and the return then needs that report.
    const baselineAuthTimeMs =
      action === 'unlink-password'
        ? await this.requireProvider()
            .lastAuthProof()
            .then((proof) => proof.authTimeMs)
            .catch(() => null)
        : null;
    const intent = createPendingLinkIntent(user.uid, action, this.nowFn(), baselineAuthTimeMs);
    this.pendingLinkStore.save(intent);
    const saved = this.pendingLinkStore.load();
    if (
      !saved ||
      saved.uid !== intent.uid ||
      saved.action !== action ||
      saved.createdAt !== intent.createdAt ||
      (saved.baselineAuthTimeMs ?? null) !== intent.baselineAuthTimeMs
    ) {
      this.pendingLinkStore.clear();
      throw new Error(
        'This browser would not save the pending change, so Google confirmation cannot continue here. Nothing was changed. Try again in a browser tab or on desktop.',
      );
    }
    try {
      await start();
    } catch (e) {
      this.pendingLinkStore.clear();
      throw e;
    }
  }

  /**
   * Decides, on the load that follows a redirect, what a stored
   * sign-in-method intent means: report a completed Google link, arm
   * the in-app finish, or explain why nothing changed. Changes no
   * sign-in method itself.
   */
  private async evaluatePendingLinkOnReturn(
    redirect: RedirectOutcome,
    user: AuthUser | null,
  ): Promise<void> {
    const intent = this.pendingLinkStore.load();
    if (!intent) {
      // No intent (storage unavailable, or another tab): still do
      // not drop a link outcome on the floor when signed in.
      if (user && redirect.operationType === 'link' && redirect.uid === user.uid) {
        this.linkNoticeState =
          'Google sign-in added. You can now sign in with Google or your password; both open the same collection.';
        this.refreshSnapshot();
      } else if (user && redirect.errorCode === 'auth/credential-already-in-use') {
        this.linkNoticeState = redirect.error;
        this.refreshSnapshot();
      }
      return;
    }
    let authTimeMs: number | null = null;
    let signInProvider: string | null = null;
    if (user && user.uid === intent.uid) {
      const proof = await this.requireProvider()
        .lastAuthProof()
        .catch(() => ({ authTimeMs: null, signInProvider: null }));
      authTimeMs = proof.authTimeMs;
      signInProvider = proof.signInProvider;
    }
    const outcome = evaluatePendingLink({
      intent,
      uid: user?.uid ?? null,
      providers: user?.providers ?? [],
      operationType: redirect.operationType,
      redirectUid: redirect.uid,
      authTimeMs,
      signInProvider,
      redirectError: redirect.error,
      redirectErrorCode: redirect.errorCode,
      now: this.nowFn(),
    });
    switch (outcome.kind) {
      case 'linked':
        this.clearPendingLink();
        this.linkNoticeState =
          'Google sign-in added. You can now sign in with Google or your password; both open the same collection.';
        break;
      case 'resume':
        this.pendingLinkResume = {
          intent: outcome.intent,
          email: user?.email ?? null,
          redirectReauthenticated: outcome.redirectReauthenticated,
        };
        break;
      case 'expired':
        this.clearPendingLink();
        this.linkNoticeState =
          'Your sign-in methods were not changed: the Google confirmation took too long and expired. Start again from Settings.';
        break;
      case 'wrong-account':
        this.clearPendingLink();
        this.linkNoticeState = user
          ? 'Your sign-in methods were not changed: a different account is signed in now.'
          : 'Your sign-in methods were not changed: no account is signed in now.';
        break;
      case 'redirect-error':
        this.clearPendingLink();
        this.linkNoticeState = /nothing was changed/i.test(outcome.error)
          ? outcome.error
          : `Your sign-in methods were not changed: ${outcome.error}`;
        break;
      case 'stale-auth':
        this.clearPendingLink();
        this.linkNoticeState =
          'Your sign-in methods were not changed: the Google confirmation is no longer recent enough. Start again from Settings.';
        break;
      case 'not-confirmed':
        this.clearPendingLink();
        this.linkNoticeState =
          'Your sign-in methods were not changed: Google confirmation was not completed.';
        break;
      case 'none':
        break;
    }
    this.refreshSnapshot();
  }

  /** Starts the Google redirect flow; the page navigates away on success. */
  async signInWithGoogle(): Promise<void> {
    await this.requireProvider().signInWithGoogle();
  }

  async signOut(): Promise<void> {
    // Signing out abandons any pending deletion or sign-in-method
    // change: a later sign-in, even as the same account, must not
    // resurrect the prompt.
    this.clearPendingDeletion();
    this.clearPendingLink();
    await this.runTransition(async () => {
      if (this.current.status !== 'signed-in') return;
      const provider = this.authProvider;
      await this.teardownCurrent();
      if (provider?.configured) {
        // If this fails the local teardown already happened; the auth
        // listener reconciles on the next reload (ready() restores the user).
        await provider.signOut().catch(() => {});
      }
      const placeholder = await this.freshPlaceholder();
      this.replace({ status: 'signed-out', user: null, col: placeholder, authError: null });
      // Explicit sign-out relaunches to the sign-in screen (#341),
      // even when a guest collection also exists on the device.
      await this.rememberStartupMode('auth');
    });
  }

  /**
   * Permanently deletes the signed-in account (issue #35, FIREBASE_SYNC_DESIGN.md §12-13).
   *
   * Staged, in this order:
   * 0. Re-authenticate (#249). Firebase refuses to delete an Auth user
   *    whose sign-in is more than a few minutes old
   *    (auth/requires-recent-login); discovering that after the subtree
   *    is gone leaves a half-deleted account: synced data wiped, Auth
   *    user alive, app still signed in. Re-authenticating first means
   *    a stale session or a wrong password aborts with nothing touched
   *    — sync still running, subtree and local data intact — and the
   *    user can retry in place. Password accounts pass the password
   *    they just typed; Google accounts re-authenticate with Google —
   *    by popup where popups work, and by redirect in the installed
   *    iOS app or when a popup is blocked or unavailable (#252). The
   *    redirect path returns { redirecting: true } with nothing
   *    deleted: a pending-deletion intent is persisted first, and on
   *    return the user confirms once more in the app before
   *    resumePendingDeletion() runs stages 1-3.
   * 1. Stop sync, then delete the user's Firestore subtree (all nine
   *    collections). A failure here aborts with the Auth user still
   *    present and the local database intact, and sync is restarted
   *    so the user can retry.
   * 2. Delete the Firebase Auth user. The recent re-authentication
   *    makes the recent-login refusal unreachable in practice; any
   *    other failure here aborts with local data intact, and a retry
   *    finds an empty subtree and proceeds.
   * 3. Close and delete the account's local IndexedDB database, drop
   *    the account from the device's known-accounts list, and show the
   *    sign-in screen. A failure here still ends signed-out (the
   *    account is gone remotely); the local database is orphaned but
   *    unreachable, keyed as it is by the deleted account's UID, and
   *    the error is reported so the user knows.
   *
   * Returns the number of Firestore documents deleted, or
   * { deletedDocs: 0, redirecting: true } when Google confirmation
   * continues by redirect and nothing has been deleted yet. Never
   * deletes the legacy local-only database or any other account's data.
   */
  async deleteAccount(password?: string): Promise<{ deletedDocs: number; redirecting?: boolean }> {
    const user = this.current.user;
    if (this.current.status !== 'signed-in' || !user) {
      throw new Error('No account is signed in');
    }
    // A fresh attempt supersedes any earlier pending intent.
    this.clearPendingDeletion();
    this.clearPendingLink();
    const providers = user.providers ?? [];
    const googleOnly = providers.includes('google.com') && !providers.includes('password');
    if (googleOnly && this.preferRedirectReauth()) {
      // Installed iOS app: popups are unreliable there, so confirm
      // with Google by redirect, as sign-in already does (#252).
      return this.startRedirectDeletion(user);
    }
    // Stage 0 (#249): prove a recent sign-in before any destructive
    // step. Outside the transition below on purpose: a failure here
    // must not stop sync or touch the subtree, so the account is left
    // exactly as it was and the user can retry immediately.
    try {
      await this.requireProvider().reauthenticate(password);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        // These codes only come from the Google popup path, so this
        // is safe even when the snapshot's provider list is unknown.
        // The popup could not open at all; the user already asked to
        // delete and to confirm with Google, so continue that same
        // confirmation by redirect. A dismissed popup
        // (auth/popup-closed-by-user) is a cancellation and does not
        // fall through to here.
        return this.startRedirectDeletion(user);
      }
      throw e;
    }
    return this.deleteAccountAfterReauth(user);
  }

  /**
   * Persists the pending-deletion intent, then leaves for Google.
   * The intent (uid and timestamps only, no credentials) is what the
   * return load checks before offering to resume; if it cannot be
   * persisted the redirect would be a dead end, so fail here instead,
   * with nothing deleted.
   */
  private async startRedirectDeletion(user: AuthUser): Promise<{ deletedDocs: number; redirecting: true }> {
    const intent = createPendingDeletionIntent(user.uid, this.nowFn());
    this.pendingStore.save(intent);
    const saved = this.pendingStore.load();
    if (!saved || saved.uid !== intent.uid || saved.createdAt !== intent.createdAt) {
      this.pendingStore.clear();
      throw new Error(
        'This browser would not save the pending deletion, so Google confirmation cannot continue here. Nothing was deleted. Try again in a browser tab or on desktop.',
      );
    }
    try {
      await this.requireProvider().reauthenticateWithGoogleRedirect();
    } catch (e) {
      this.pendingStore.clear();
      throw e;
    }
    return { deletedDocs: 0, redirecting: true };
  }

  /**
   * Decides, on the load that follows a redirect, whether a stored
   * deletion intent may resume. Arms the confirmation prompt only
   * for the same account, unexpired, with a recent authentication;
   * every other outcome clears the intent and leaves a notice.
   * Deletes nothing either way.
   */
  private async evaluatePendingDeletionOnReturn(redirect: RedirectOutcome, user: AuthUser | null): Promise<void> {
    const intent = this.pendingStore.load();
    if (!intent) return;
    let authTimeMs: number | null = null;
    if (user && user.uid === intent.uid) {
      authTimeMs = await this.requireProvider()
        .lastAuthTime()
        .catch(() => null);
    }
    const outcome = evaluatePendingDeletion({
      intent,
      uid: user?.uid ?? null,
      authTimeMs,
      redirectReauthenticated:
        redirect.operationType === 'reauthenticate' && redirect.uid === intent.uid,
      redirectError: redirect.error,
      now: this.nowFn(),
    });
    switch (outcome.kind) {
      case 'resume':
        this.pendingResume = {
          intent: outcome.intent,
          email: user?.email ?? null,
          redirectReauthenticated: outcome.redirectReauthenticated,
        };
        break;
      case 'expired':
        this.clearPendingDeletion();
        this.deletionNoticeState =
          'Your account was not deleted: the Google confirmation took too long and expired. Nothing was deleted. Start again from Settings if you still want to delete your account.';
        break;
      case 'wrong-account':
        this.clearPendingDeletion();
        this.deletionNoticeState = user
          ? 'Your account was not deleted: a different account is signed in now. Nothing was deleted.'
          : 'Your account was not deleted: no account is signed in now. Nothing was deleted.';
        break;
      case 'redirect-error':
        this.clearPendingDeletion();
        this.deletionNoticeState = /nothing was deleted/i.test(outcome.error)
          ? `Your account was not deleted. ${outcome.error}`
          : `Your account was not deleted: ${outcome.error} Nothing was deleted.`;
        break;
      case 'stale-auth':
        this.clearPendingDeletion();
        this.deletionNoticeState =
          'Your account was not deleted: the Google confirmation is no longer recent enough. Nothing was deleted. Start again from Settings if you still want to delete your account.';
        break;
      case 'not-confirmed':
        this.clearPendingDeletion();
        this.deletionNoticeState =
          'Your account was not deleted: Google confirmation was not completed. Nothing was deleted.';
        break;
      case 'none':
        break;
    }
    this.refreshSnapshot();
  }

  /**
   * Runs the deletion the user just confirmed in the app after a
   * redirect re-authentication (#252). Recency is re-checked at this
   * moment, not just on return: a user who sat at the prompt past
   * Firebase's recent-login window is asked to start again, with
   * nothing deleted, rather than discovering it after the subtree
   * is gone (#249).
   */
  async resumePendingDeletion(): Promise<{ deletedDocs: number }> {
    const pending = this.pendingResume;
    if (!pending) throw new Error('No account deletion is waiting for confirmation');
    const user = this.current.user;
    const stored = this.pendingStore.load();
    const fail = (message: string): never => {
      this.clearPendingDeletion();
      this.refreshSnapshot();
      throw new Error(message);
    };
    if (this.current.status !== 'signed-in' || !user || user.uid !== pending.intent.uid) {
      fail('Your account was not deleted: a different account is signed in now. Nothing was deleted.');
    }
    if (!stored || stored.uid !== pending.intent.uid || stored.createdAt !== pending.intent.createdAt) {
      fail('Your account was not deleted: the pending deletion is no longer saved. Nothing was deleted. Start again from Settings.');
    }
    if (this.nowFn() > pending.intent.expiresAt) {
      fail('Your account was not deleted: the Google confirmation expired. Nothing was deleted. Start again from Settings.');
    }
    const authTimeMs = await this.requireProvider()
      .lastAuthTime()
      .catch(() => null);
    const recent = pending.redirectReauthenticated
      ? isAuthTimeRecent(authTimeMs, this.nowFn())
      : isAuthRecentForIntent(pending.intent, authTimeMs, this.nowFn());
    if (!recent) {
      fail(
        'Your account was not deleted: the Google confirmation is no longer recent enough. Nothing was deleted. Start again from Settings.',
      );
    }
    return this.deleteAccountAfterReauth(user!);
  }

  /** Cancels a deletion waiting for in-app confirmation. Deletes nothing. */
  cancelPendingDeletion(): void {
    this.clearPendingDeletion();
    this.refreshSnapshot();
  }

  /** Dismisses the notice explaining why a pending deletion did not resume. */
  clearDeletionNotice(): void {
    this.deletionNoticeState = null;
    this.refreshSnapshot();
  }

  /**
   * Stages 1-3 of account deletion, after stage 0 re-authentication
   * has succeeded (popup, password, or a confirmed redirect resume).
   */
  private async deleteAccountAfterReauth(user: AuthUser): Promise<{ deletedDocs: number }> {
    // The intent has done its job once deletion starts; a failure or
    // a crash from here must not resurrect the prompt on next load.
    this.clearPendingDeletion();
    const dbName = await accountDbName(user.uid);
    let deletedDocs = 0;
    // Phase 1 (remote): subtree, then Auth user. Any failure restores
    // the sync client and leaves the account signed in.
    try {
      await this.runTransition(async () => {
        this.syncClientInstance.stop();
        const client = this.syncClientInstance;
        if (client.kind === 'firestore' && client.deleteAccountData) {
          deletedDocs = await client.deleteAccountData();
        }
        await this.requireProvider().deleteUser();
      });
    } catch (e) {
      await this.runTransition(async () => {
        if (this.current.status === 'signed-in') {
          this.replace({ status: 'signed-in', user, col: this.current.col, authError: null });
        }
      });
      throw e;
    }
    // Phase 2 (local): the account is gone remotely. End signed-out
    // even if a local step fails, and report the failure.
    let localError: unknown = null;
    await this.runTransition(async () => {
      try {
        await this.teardownCurrent();
      } catch (e) {
        localError = e;
      }
      // Close regardless so our own connection cannot block the delete.
      await this.current.col.close().catch(() => {});
      try {
        await this.deletePersistence(dbName);
      } catch (e) {
        if (!localError) localError = e;
      }
      try {
        await this.meta.removeAccount(user.uid);
      } catch (e) {
        if (!localError) localError = e;
      }
      const placeholder = await this.freshPlaceholder();
      this.replace({ status: 'signed-out', user: null, col: placeholder, authError: null });
      await this.rememberStartupMode('auth');
    });
    if (localError) throw localError;
    return { deletedDocs };
  }

  /** Opens the legacy local-only collection and remembers the choice (#341). */
  async continueLocally(): Promise<void> {
    await this.runTransition(async () => {
      if (this.current.status !== 'local') await this.openLocalInner();
      await this.rememberStartupMode('local');
    });
  }

  /** Shows the sign-in screen, tearing the local collection down first. */
  async showAuthScreen(): Promise<void> {
    if (!this.authConfigured) return;
    await this.runTransition(async () => {
      if (this.current.status === 'signed-out') return;
      await this.teardownCurrent();
      const placeholder = await this.freshPlaceholder();
      this.replace({ status: 'signed-out', user: null, col: placeholder, authError: null });
      // Asking for the sign-in screen is the last explicit choice:
      // a relaunch before signing in returns here, not to the decks.
      await this.rememberStartupMode('auth');
    });
  }

  /**
   * Records the startup choice best-effort: a device-meta write
   * failure must never block opening a collection or signing out.
   * The next launch simply decides again (an existing guest
   * collection is re-adopted by startupLocalChoice).
   */
  private async rememberStartupMode(mode: StartupMode): Promise<void> {
    try {
      await this.meta.setStartupMode(mode);
    } catch {
      // Best effort only; see above.
    }
  }

  /** Shows the sign-in screen over a fresh placeholder collection. */
  private async openSignedOut(authError: string | null): Promise<void> {
    await this.runTransition(async () => {
      await this.teardownCurrent();
      const placeholder = await this.freshPlaceholder();
      this.replace({ status: 'signed-out', user: null, col: placeholder, authError });
    });
  }

  /**
   * Whether a signed-out launch opens the local collection (#341),
   * and on which persistence: undefined keeps the sign-in screen,
   * null opens local-only mode on a fresh persistence, and a
   * persistence is the peeked legacy database to adopt as-is. The
   * recorded choice wins. With no recorded choice — a device from
   * before the choice existed — an existing local collection with
   * real content marks a returning guest; a genuinely new device
   * (empty or defaults-only local database) gets the sign-in screen
   * as before, and onboarding after continuing.
   */
  private async startupLocalChoice(): Promise<Persistence | null | undefined> {
    let mode: StartupMode | null = null;
    try {
      mode = await this.meta.getStartupMode();
    } catch {
      mode = null;
    }
    if (mode === 'local') return null;
    if (mode === 'auth') return undefined;
    const persistence = this.createPersistence(LEGACY_DB_NAME);
    if (await this.legacyHasGuestCollection(persistence)) return persistence;
    await persistence.close?.().catch(() => {});
    return undefined;
  }

  /**
   * Peeks at the legacy local-only database without opening a
   * Collection on it (loading one would queue default rows and
   * migrations into a brand-new device's database). Real content
   * is anything a guest could have made: cards, notes, review
   * history or events, a deck or config beyond the built-in
   * Default, a custom note type, media, or a dismissed first-run
   * panel. Built-in defaults alone are not a guest collection.
   * An unreadable database reads as no collection: the sign-in
   * screen still offers "Continue without an account".
   */
  private async legacyHasGuestCollection(persistence: Persistence): Promise<boolean> {
    try {
      const rows = await persistence.loadAll();
      if (
        rows.cards.length > 0 ||
        rows.notes.length > 0 ||
        rows.revlog.length > 0 ||
        rows.events.length > 0 ||
        rows.media.length > 0
      ) {
        return true;
      }
      // A renamed or described Default deck is guest-made too:
      // renameDeck preserves the built-in id.
      if (
        rows.decks.some((row) => {
          const deck = row as { id?: unknown; name?: unknown; description?: unknown };
          return (
            deck.id !== DEFAULT_DECK_ID ||
            deck.name !== 'Default' ||
            (typeof deck.description === 'string' && deck.description !== '')
          );
        })
      ) {
        return true;
      }
      if (rows.configs.some((row) => (row as { id?: unknown }).id !== DEFAULT_CONFIG_ID)) return true;
      const builtinIds = new Set(builtinNotetypes(0).map((nt) => nt.id));
      if (rows.notetypes.some((row) => !builtinIds.has(Number((row as { id?: unknown }).id)))) {
        return true;
      }
      const settings = (rows.meta as { key?: unknown; value?: unknown }[]).find(
        (m) => m.key === 'settings',
      )?.value as { onboardingDismissed?: unknown } | undefined;
      if (settings?.onboardingDismissed === true) return true;
      const mediaNames = (persistence as { mediaNames?: () => Promise<string[]> }).mediaNames;
      if (mediaNames && (await mediaNames.call(persistence)).length > 0) return true;
      return false;
    } catch {
      return false;
    }
  }

  private requireProvider(): AuthProvider {
    const provider = this.authProvider;
    if (!provider || !provider.configured) throw new Error('Firebase Auth is not configured for this install');
    return provider;
  }

  private async handleAuthChange(user: AuthUser | null): Promise<void> {
    // Signed out or switched account elsewhere: a pending deletion
    // for the previous account must not follow into this session.
    this.clearPendingDeletionForOther(user?.uid ?? null);
    this.clearPendingLinkForOther(user?.uid ?? null);
    await this.runTransition(async () => {
      if (user) {
        await this.openAccountInner(user);
      } else if (this.current.status === 'signed-in') {
        // Signed out in another tab: drop the account's collection.
        await this.teardownCurrent();
        const placeholder = await this.freshPlaceholder();
        this.replace({ status: 'signed-out', user: null, col: placeholder, authError: null });
        await this.rememberStartupMode('auth');
      }
    });
  }

  private async openLocalInner(persistence?: Persistence): Promise<void> {
    await this.teardownCurrent();
    const col = new Collection(persistence ?? this.createPersistence(LEGACY_DB_NAME));
    await col.load();
    this.replace({ status: 'local', user: null, col, authError: null });
  }

  private async openAccountInner(user: AuthUser): Promise<void> {
    if (this.current.status === 'signed-in' && this.current.user?.uid === user.uid) {
      // Same account, so the collection and sync client stay as they
      // are (both are keyed by the uid). The identity details can
      // still have moved — an email change verified in another tab
      // or on another device (#278) reaches this session as an
      // auth-state event with the new address — so refresh the
      // snapshot and the known-accounts list instead of showing the
      // old address until the next sign-in.
      const prev = this.current.user;
      const providersChanged =
        (prev.providers ?? []).join(',') !== (user.providers ?? []).join(',');
      if (prev.email !== user.email || providersChanged) {
        await this.meta.recordAccount(user.uid, user.email);
        this.current = { ...this.current, user };
        this.emit();
      }
      await this.rememberStartupMode('auth');
      return;
    }
    await this.teardownCurrent();
    const persistence = this.createPersistence(await accountDbName(user.uid));
    await this.migrateLegacyIfNeeded(user, persistence);
    const col = new Collection(persistence);
    await col.load();
    await this.meta.recordAccount(user.uid, user.email);
    this.replace({ status: 'signed-in', user, col, authError: null });
    // A signed-in device relaunches to the account; if the session
    // later disappears, the sign-in screen (not the guest decks) is
    // where the account's data is reached again (#341).
    await this.rememberStartupMode('auth');
  }

  /**
   * Copies the pre-auth local collection into a fresh account database,
   * once per device. The legacy database is left untouched as a backup and
   * is never deleted by this flow. Runs before the account collection loads.
   */
  private async migrateLegacyIfNeeded(user: AuthUser, persistence: Persistence): Promise<void> {
    const existing = await persistence.loadAll();
    if (!STORES.every((s) => existing[s].length === 0)) return;
    if (await this.meta.getLegacyMigratedTo()) return;
    const legacy = this.createPersistence(LEGACY_DB_NAME);
    try {
      const rows = await legacy.loadAll();
      const puts = rowsToPuts(rows);
      // IdbPersistence.loadAll() returns [] for media: blobs load lazily
      // (src/core/db.ts), so copy media by name the way
      // Collection.replaceWithStaged does. Without this the rows migrate
      // but their blobs never do, and cards referencing media silently
      // break in the new account (its mediaNames stays empty).
      const mediaRows = puts.get('media')!;
      const mediaNames = await (legacy as { mediaNames?: () => Promise<string[]> }).mediaNames?.();
      for (const name of mediaNames ?? []) {
        if (mediaRows.has(name)) continue;
        const blob = await (legacy as { getMedia?: (name: string) => Promise<Blob | undefined> }).getMedia?.(name);
        if (!blob) throw new Error(`Legacy media "${name}" could not be read`);
        mediaRows.set(name, { name, data: blob });
      }
      if ([...puts.values()].some((m) => m.size > 0)) {
        await persistence.write(puts, new Map());
      }
    } finally {
      await legacy.close?.();
    }
    await this.meta.setLegacyMigratedTo(user.uid);
  }

  private async freshPlaceholder(): Promise<Collection> {
    const col = new Collection(new MemoryPersistence());
    await col.load();
    return col;
  }

  /**
   * Stops the sync client (in-flight results are discarded), flushes
   * pending writes, then drops in-memory state and closes the database.
   * A failed flush rejects: the caller must not proceed, or unflushed
   * changes would be lost with the disposed collection.
   */
  private async teardownCurrent(): Promise<void> {
    this.syncClientInstance.stop();
    const col = this.current.col;
    await col.flush();
    await col.close();
  }
}

/** The app-wide session; UI code imports `col` and `syncClient` from here. */
export let col: Collection;
export let syncClient: SyncClientLike;
export const session = new AccountSession({
  onReplace: (nextCol, nextClient) => {
    col = nextCol;
    syncClient = nextClient;
  },
});
col = session.col;
syncClient = session.syncClient;

/** Runs the app-wide session's init; called once by main.tsx. */
export function initSession(): Promise<void> {
  return session.init();
}
