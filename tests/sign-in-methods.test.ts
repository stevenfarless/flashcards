/**
 * Sign-in method linking (#280): a password account adds Google, a
 * Google account adds a password, and either method can be removed
 * when both are present — always re-authenticating first, never
 * removing the last method, never merging an account that already
 * owns the method, and never changing the uid (so the collection is
 * the same before and after). Google confirmation goes by redirect
 * in the installed iOS app and when a popup is blocked; the pending
 * intent carries no password, so adding one asks again on return.
 * The Firebase SDK and app config are mocked: no network, no real
 * project, and no real account is touched.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = {
  linkWithPopup: vi.fn(async (..._args: unknown[]) => ({ user: fakeSdkUser })),
  linkWithRedirect: vi.fn(async (..._args: unknown[]) => {}),
  linkWithCredential: vi.fn(async (..._args: unknown[]) => ({ user: fakeSdkUser })),
  unlink: vi.fn(async (..._args: unknown[]) => fakeSdkUser),
  reauthenticateWithPopup: vi.fn(async (..._args: unknown[]) => ({ user: fakeSdkUser })),
  credential: vi.fn((email: string, password: string) => ({ email, password })),
};
const fakeSdkUser = {
  uid: 'uid-a',
  email: 'a@example.com',
  providerData: [{ providerId: 'password' }, { providerId: 'google.com' }],
  getIdTokenResult: async () => ({
    authTime: new Date(1_700_000_000_000).toISOString(),
    claims: { firebase: { sign_in_provider: 'google.com' } },
  }),
};
const fakeAuth: { currentUser: typeof fakeSdkUser | null } = { currentUser: fakeSdkUser };

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class GoogleAuthProvider {},
  EmailAuthProvider: { credential: (...args: unknown[]) => sdk.credential(...(args as [string, string])) },
  linkWithPopup: (...args: unknown[]) => sdk.linkWithPopup(...(args as [])),
  linkWithRedirect: (...args: unknown[]) => sdk.linkWithRedirect(...(args as [])),
  linkWithCredential: (...args: unknown[]) => sdk.linkWithCredential(...(args as [])),
  unlink: (...args: unknown[]) => sdk.unlink(...(args as [])),
  reauthenticateWithPopup: (...args: unknown[]) => sdk.reauthenticateWithPopup(...(args as [])),
}));

vi.mock('../src/firebase', () => ({
  getFirebaseAuth: async () => fakeAuth,
  isFirebaseConfigured: () => true,
}));

import {
  FirebaseAuthProvider,
  friendlyAuthError,
  NO_REDIRECT,
  type AuthProvider,
  type AuthUser,
  type RedirectOutcome,
} from '../src/core/auth';
import { MemoryPersistence, type Persistence } from '../src/core/db';
import type { DeviceMetaLike, KnownAccount, StartupMode } from '../src/core/deviceMeta';
import {
  createPendingLinkIntent,
  evaluatePendingLink,
  localStoragePendingLinkStore,
  type PendingLinkIntent,
  type PendingLinkStore,
} from '../src/core/pendingLink';
import { LocalSyncClient } from '../src/sync/client';
import { AccountSession } from '../src/ui/session';

class MemoryDeviceMeta implements DeviceMetaLike {
  private accounts: KnownAccount[] = [];
  private migratedTo: string | null = null;
  startupMode: StartupMode | null = null;
  async getKnownAccounts() {
    return [...this.accounts];
  }
  async recordAccount(uid: string, email: string | null) {
    this.accounts = this.accounts.filter((a) => a.uid !== uid);
    this.accounts.unshift({ uid, email, lastSeen: Date.now() });
  }
  async removeAccount(uid: string) {
    this.accounts = this.accounts.filter((a) => a.uid !== uid);
  }
  async getLegacyMigratedTo() {
    return this.migratedTo;
  }
  async setLegacyMigratedTo(uid: string) {
    this.migratedTo = uid;
  }
  async getStartupMode() {
    return this.startupMode;
  }
  async setStartupMode(mode: StartupMode) {
    this.startupMode = mode;
  }
}

class MemoryLinkStore implements PendingLinkStore {
  intent: PendingLinkIntent | null = null;
  /** When false, saves silently fail (storage unavailable). */
  writable = true;
  load() {
    return this.intent;
  }
  save(intent: PendingLinkIntent) {
    if (this.writable) this.intent = intent;
  }
  clear() {
    this.intent = null;
  }
}

/** Controllable auth provider: one account, no network, no Firebase SDK. */
class FakeAuthProvider implements AuthProvider {
  configured = true;
  providers: string[] = ['password'];
  password = 'secret1';
  email: string | null = 'a@example.com';
  uid = 'uid-a';
  calls: string[] = [];
  /** Per-method failure injection, keyed by call name. */
  errors = new Map<string, unknown>();
  redirect: RedirectOutcome = NO_REDIRECT;
  authTimeMs: number | null = null;
  signInProvider: string | null = null;
  private current: AuthUser | null = null;
  private listeners = new Set<(u: AuthUser | null) => void>();

  user(): AuthUser {
    return { uid: this.uid, email: this.email, providers: [...this.providers] };
  }
  restore(user: AuthUser | null) {
    this.current = user;
    if (user) {
      this.uid = user.uid;
      this.email = user.email;
      this.providers = [...(user.providers ?? [])];
    }
  }
  private fail(name: string) {
    const e = this.errors.get(name);
    if (e) throw e;
  }
  async ready() {
    return this.current;
  }
  onAuthStateChanged(cb: (u: AuthUser | null) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  async signInWithEmail(email: string) {
    this.email = email;
    this.current = this.user();
    return this.current;
  }
  async signUpWithEmail(email: string) {
    return this.signInWithEmail(email);
  }
  async sendPasswordReset() {}
  async signInWithGoogle() {
    throw new Error('Google sign-in is not available in tests');
  }
  async signOut() {
    this.current = null;
  }
  async reauthenticate(password?: string) {
    this.calls.push(`reauthenticate:${password ?? ''}`);
    this.fail('reauthenticate');
    if (this.providers.includes('password') && password !== this.password) {
      throw Object.assign(new Error('wrong password'), { code: 'auth/invalid-credential' });
    }
  }
  async reauthenticateWithGoogle() {
    this.calls.push('reauthenticateWithGoogle');
    this.fail('reauthenticateWithGoogle');
  }
  async reauthenticateWithGoogleRedirect() {
    this.calls.push('reauthenticateWithGoogleRedirect');
    this.fail('reauthenticateWithGoogleRedirect');
  }
  async linkGoogleWithPopup() {
    this.calls.push('linkGoogleWithPopup');
    this.fail('linkGoogleWithPopup');
    if (!this.providers.includes('google.com')) this.providers.push('google.com');
    this.current = this.user();
    return this.current;
  }
  async linkGoogleWithRedirect() {
    this.calls.push('linkGoogleWithRedirect');
    this.fail('linkGoogleWithRedirect');
  }
  async linkPassword(newPassword: string) {
    this.calls.push(`linkPassword:${newPassword}`);
    this.fail('linkPassword');
    this.password = newPassword;
    if (!this.providers.includes('password')) this.providers.push('password');
    this.current = this.user();
    return this.current;
  }
  async unlinkProvider(providerId: string) {
    this.calls.push(`unlink:${providerId}`);
    this.fail('unlink');
    this.providers = this.providers.filter((p) => p !== providerId);
    this.current = this.user();
    return this.current;
  }
  async updatePassword() {}
  async verifyBeforeUpdateEmail() {}
  async lastAuthTime() {
    return this.authTimeMs;
  }
  async lastAuthProof() {
    return { authTimeMs: this.authTimeMs, signInProvider: this.signInProvider };
  }
  async deleteUser() {
    this.current = null;
  }
  async checkRedirect() {
    return this.redirect;
  }
}

interface Harness {
  auth: FakeAuthProvider;
  session: AccountSession;
  linkStore: MemoryLinkStore;
  clock: { now: number };
  preferRedirect: { value: boolean };
  respawn: (opts: {
    user: AuthUser | null;
    redirect?: RedirectOutcome;
    authTimeMs?: number | null;
    signInProvider?: string | null;
  }) => { auth: FakeAuthProvider; session: AccountSession };
}

function makeHarness(): Harness {
  const stores = new Map<string, Persistence>();
  const meta = new MemoryDeviceMeta();
  const linkStore = new MemoryLinkStore();
  const clock = { now: 1_700_000_000_000 };
  const preferRedirect = { value: false };
  const build = (auth: FakeAuthProvider) =>
    new AccountSession({
      authProvider: auth,
      deviceMetaStore: meta,
      createPersistence: (name) => {
        let p = stores.get(name);
        if (!p) {
          p = new MemoryPersistence();
          stores.set(name, p);
        }
        return p;
      },
      createSyncClient: () => new LocalSyncClient(),
      pendingLinkStore: linkStore,
      now: () => clock.now,
      preferRedirectReauth: () => preferRedirect.value,
    });
  const auth = new FakeAuthProvider();
  return {
    auth,
    session: build(auth),
    linkStore,
    clock,
    preferRedirect,
    respawn: (opts) => {
      const next = new FakeAuthProvider();
      next.restore(opts.user);
      next.redirect = opts.redirect ?? NO_REDIRECT;
      next.authTimeMs = opts.authTimeMs ?? null;
      next.signInProvider = opts.signInProvider ?? null;
      return { auth: next, session: build(next) };
    },
  };
}

const err = (code: string) => Object.assign(new Error(code), { code });

describe('linking Google to a password account', () => {
  it('re-authenticates with the password, links by popup, same uid and collection', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    const col = h.session.col;

    const result = await h.session.linkGoogle('secret1');

    expect(result.redirecting).toBe(false);
    expect(h.auth.calls).toEqual(['reauthenticate:secret1', 'linkGoogleWithPopup']);
    expect(h.session.user?.providers).toEqual(['password', 'google.com']);
    expect(h.session.user?.uid).toBe('uid-a');
    expect(h.session.col).toBe(col);
    expect(h.session.status).toBe('signed-in');
  });

  it('a wrong current password aborts before linking', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await expect(h.session.linkGoogle('wrong-password')).rejects.toMatchObject({
      code: 'auth/invalid-credential',
    });
    expect(h.auth.calls).toEqual(['reauthenticate:wrong-password']);
    expect(h.session.user?.providers).toEqual(['password']);
  });

  it('refuses when Google is already added, and when signed out', async () => {
    const h = makeHarness();
    await h.session.init();
    await expect(h.session.linkGoogle('secret1')).rejects.toThrow(/No account is signed in/);
    h.auth.providers = ['password', 'google.com'];
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await expect(h.session.linkGoogle('secret1')).rejects.toThrow(/already added/);
    expect(h.auth.calls).toEqual([]);
  });

  it('credential-already-in-use changes nothing and merges nothing', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    h.auth.errors.set('linkGoogleWithPopup', err('auth/credential-already-in-use'));
    await expect(h.session.linkGoogle('secret1')).rejects.toMatchObject({
      code: 'auth/credential-already-in-use',
    });
    expect(h.session.user?.providers).toEqual(['password']);
    expect(friendlyAuthError(err('auth/credential-already-in-use'))).toMatch(/not merged/);
  });

  it('a blocked popup falls back to redirect with a saved intent; a dismissed popup does not', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    h.auth.errors.set('linkGoogleWithPopup', err('auth/popup-blocked'));
    const result = await h.session.linkGoogle('secret1');
    expect(result.redirecting).toBe(true);
    expect(h.auth.calls).toEqual([
      'reauthenticate:secret1',
      'linkGoogleWithPopup',
      'linkGoogleWithRedirect',
    ]);
    expect(h.linkStore.intent).toMatchObject({ uid: 'uid-a', action: 'link-google' });

    const h2 = makeHarness();
    await h2.session.init();
    await h2.session.signUpWithEmail('a@example.com', 'secret1');
    h2.auth.errors.set('linkGoogleWithPopup', err('auth/popup-closed-by-user'));
    await expect(h2.session.linkGoogle('secret1')).rejects.toMatchObject({
      code: 'auth/popup-closed-by-user',
    });
    expect(h2.auth.calls).not.toContain('linkGoogleWithRedirect');
    expect(h2.linkStore.intent).toBeNull();
  });

  it('installed iOS: password re-auth, then link by redirect, success reported on return', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    const result = await h.session.linkGoogle('secret1');
    expect(result.redirecting).toBe(true);
    expect(h.auth.calls).toEqual(['reauthenticate:secret1', 'linkGoogleWithRedirect']);

    // Return load: Firebase completed the link, provider list shows it.
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'link', uid: 'uid-a' },
    });
    await next.session.init();
    expect(next.session.snapshot.linkNotice).toMatch(/Google sign-in added/);
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(h.linkStore.intent).toBeNull();
    expect(next.session.user?.providers).toEqual(['password', 'google.com']);
  });

  it('redirect return with credential-already-in-use explains no merge, providers unchanged', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await h.session.linkGoogle('secret1');

    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password'] },
      redirect: {
        error: friendlyAuthError(err('auth/credential-already-in-use')),
        errorCode: 'auth/credential-already-in-use',
        operationType: null,
        uid: null,
      },
    });
    await next.session.init();
    expect(next.session.snapshot.linkNotice).toMatch(/different account/);
    expect(next.session.snapshot.linkNotice).toMatch(/not merged/);
    expect(next.session.user?.providers).toEqual(['password']);
    expect(h.linkStore.intent).toBeNull();
  });

  it('abandoned at Google: return without the link says nothing changed', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await h.session.linkGoogle('secret1');
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password'] },
    });
    await next.session.init();
    expect(next.session.snapshot.linkNotice).toMatch(/not changed/);
    expect(h.linkStore.intent).toBeNull();
  });
});

describe('adding a password to a Google account', () => {
  async function googleSession(h: Harness) {
    h.auth.providers = ['google.com'];
    await h.session.init();
    await h.session.signInWithEmail('a@example.com', 'unused');
    h.auth.calls = [];
  }

  it('re-authenticates with Google, then links the password, same collection', async () => {
    const h = makeHarness();
    await googleSession(h);
    const col = h.session.col;
    const result = await h.session.addPassword('new-secret');
    expect(result.redirecting).toBe(false);
    expect(h.auth.calls).toEqual(['reauthenticateWithGoogle', 'linkPassword:new-secret']);
    expect(h.session.user?.providers).toEqual(['google.com', 'password']);
    expect(h.session.col).toBe(col);
  });

  it('validates the password and refuses accounts that already have one, before any call', async () => {
    const h = makeHarness();
    await googleSession(h);
    await expect(h.session.addPassword('12345')).rejects.toThrow(/at least 6 characters/);
    expect(h.auth.calls).toEqual([]);

    const h2 = makeHarness();
    await h2.session.init();
    await h2.session.signUpWithEmail('a@example.com', 'secret1');
    await expect(h2.session.addPassword('new-secret')).rejects.toThrow(/already has a password/);
    expect(h2.auth.calls).toEqual([]);
  });

  it('installed iOS: redirect re-auth, password never persisted, entered again on return', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await googleSession(h);
    const result = await h.session.addPassword('new-secret');
    expect(result.redirecting).toBe(true);
    expect(h.auth.calls).toEqual(['reauthenticateWithGoogleRedirect']);
    // The intent is uid + action + timestamps only.
    expect(JSON.stringify(h.linkStore.intent)).not.toContain('new-secret');
    expect(h.linkStore.intent).toMatchObject({ uid: 'uid-a', action: 'add-password' });

    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
      authTimeMs: h.clock.now,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'add-password' });
    expect(next.session.user?.providers).toEqual(['google.com']);

    await next.session.resumePendingLink('new-secret');
    expect(next.auth.calls).toEqual(['linkPassword:new-secret']);
    expect(next.session.user?.providers).toEqual(['google.com', 'password']);
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(h.linkStore.intent).toBeNull();
  });

  it('cancelling on return changes nothing', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await googleSession(h);
    await h.session.addPassword('new-secret');
    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
      authTimeMs: h.clock.now,
    });
    await next.session.init();
    next.session.cancelPendingLink();
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(h.linkStore.intent).toBeNull();
    expect(next.session.user?.providers).toEqual(['google.com']);
    await expect(next.session.resumePendingLink('new-secret')).rejects.toThrow(/No sign-in method/);
  });

  it('expired, wrong-account, and stale returns never arm the finish', async () => {
    for (const variant of ['expired', 'wrong-account', 'stale'] as const) {
      const h = makeHarness();
      h.preferRedirect.value = true;
      await googleSession(h);
      await h.session.addPassword('new-secret');
      if (variant === 'expired') h.clock.now += 16 * 60_000;
      if (variant === 'stale') h.clock.now += 10 * 60_000;
      const next = h.respawn({
        user: {
          uid: variant === 'wrong-account' ? 'uid-b' : 'uid-a',
          email: 'a@example.com',
          providers: ['google.com'],
        },
        redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
        authTimeMs: h.clock.now - (variant === 'stale' ? 9 * 60_000 : 0),
      });
      await next.session.init();
      expect(next.session.snapshot.pendingLink, variant).toBeNull();
      expect(next.session.snapshot.linkNotice, variant).toMatch(/not changed/);
      expect(h.linkStore.intent, variant).toBeNull();
    }
  });

  it('a blocked Google popup falls back to the redirect path', async () => {
    const h = makeHarness();
    await googleSession(h);
    h.auth.errors.set('reauthenticateWithGoogle', err('auth/popup-blocked'));
    const result = await h.session.addPassword('new-secret');
    expect(result.redirecting).toBe(true);
    expect(h.auth.calls).toEqual(['reauthenticateWithGoogle', 'reauthenticateWithGoogleRedirect']);
    expect(h.linkStore.intent).toMatchObject({ action: 'add-password' });
  });

  it('refuses to start a redirect it cannot persist', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await googleSession(h);
    h.linkStore.writable = false;
    await expect(h.session.addPassword('new-secret')).rejects.toThrow(/would not save/);
    expect(h.auth.calls).toEqual([]);
  });
});

describe('removing a sign-in method', () => {
  async function bothSession(h: Harness) {
    h.auth.providers = ['password', 'google.com'];
    await h.session.init();
    await h.session.signInWithEmail('a@example.com', 'secret1');
    h.auth.calls = [];
  }

  it('removing Google re-authenticates with the password that remains', async () => {
    const h = makeHarness();
    await bothSession(h);
    const result = await h.session.unlinkSignInMethod('google.com', 'secret1');
    expect(result.redirecting).toBe(false);
    expect(h.auth.calls).toEqual(['reauthenticate:secret1', 'unlink:google.com']);
    expect(h.session.user?.providers).toEqual(['password']);
  });

  it('removing the password re-authenticates with Google, not the password', async () => {
    const h = makeHarness();
    await bothSession(h);
    await h.session.unlinkSignInMethod('password');
    expect(h.auth.calls).toEqual(['reauthenticateWithGoogle', 'unlink:password']);
    expect(h.session.user?.providers).toEqual(['google.com']);
  });

  it('the last method cannot be removed, either way', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await expect(h.session.unlinkSignInMethod('password', 'secret1')).rejects.toThrow(
      /only sign-in method/,
    );
    expect(h.auth.calls).toEqual([]);

    const h2 = makeHarness();
    h2.auth.providers = ['google.com'];
    await h2.session.init();
    await h2.session.signInWithEmail('a@example.com', 'unused');
    await expect(h2.session.unlinkSignInMethod('google.com', 'secret1')).rejects.toThrow(
      /only sign-in method/,
    );
  });

  it('a method not on the account, and a wrong password, remove nothing', async () => {
    const h = makeHarness();
    await bothSession(h);
    await expect(h.session.unlinkSignInMethod('google.com', 'wrong-password')).rejects.toMatchObject({
      code: 'auth/invalid-credential',
    });
    expect(h.auth.calls).toEqual(['reauthenticate:wrong-password']);
    expect(h.session.user?.providers).toEqual(['password', 'google.com']);
  });

  it('installed iOS: removing the password confirms by redirect, then again in the app', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await bothSession(h);
    const result = await h.session.unlinkSignInMethod('password');
    expect(result.redirecting).toBe(true);
    expect(h.auth.calls).toEqual(['reauthenticateWithGoogleRedirect']);
    expect(h.session.user?.providers).toEqual(['password', 'google.com']);

    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
      authTimeMs: h.clock.now,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'unlink-password' });
    await next.session.resumePendingLink();
    expect(next.auth.calls).toEqual(['unlink:password']);
    expect(next.session.user?.providers).toEqual(['google.com']);
  });

  it('abandoned unlink redirect: a recent password sign-in does not resume it', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await bothSession(h);
    // Signed in with the password just before starting, so the
    // baseline auth time is recent — but it proves the password,
    // not the Google method that would remain.
    h.auth.authTimeMs = h.clock.now - 30_000;
    h.auth.signInProvider = 'password';
    const result = await h.session.unlinkSignInMethod('password');
    expect(result.redirecting).toBe(true);
    expect(h.linkStore.intent).toMatchObject({
      action: 'unlink-password',
      baselineAuthTimeMs: h.clock.now - 30_000,
    });

    // Abandoned at Google, back in the app with no redirect outcome,
    // having signed in with the password again since: the auth time
    // is fresh and after the intent, which used to be enough.
    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      authTimeMs: h.clock.now,
      signInProvider: 'password',
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(next.session.snapshot.linkNotice).toMatch(/not changed/);
    expect(next.session.snapshot.linkNotice).toMatch(/Google confirmation was not completed/);
    expect(next.session.user?.providers).toEqual(['password', 'google.com']);
    expect(next.auth.calls).toEqual([]);
    expect(h.linkStore.intent).toBeNull();
    await expect(next.session.resumePendingLink()).rejects.toThrow(/No sign-in method/);
  });

  it('abandoned unlink redirect: an unchanged Google auth time does not resume it', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await bothSession(h);
    // Google was proven before the user started removing the
    // password; that earlier proof is the baseline, not a fresh
    // confirmation for this removal.
    h.auth.authTimeMs = h.clock.now - 30_000;
    h.auth.signInProvider = 'google.com';
    await h.session.unlinkSignInMethod('password');

    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      authTimeMs: h.clock.now - 90_000,
      signInProvider: 'google.com',
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(next.session.snapshot.linkNotice).toMatch(/Google confirmation was not completed/);
    expect(next.session.user?.providers).toEqual(['password', 'google.com']);
    expect(next.auth.calls).toEqual([]);
    expect(h.linkStore.intent).toBeNull();
  });

  it('unlink redirect without a redirect report resumes on a moved Google auth time', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    await bothSession(h);
    h.auth.authTimeMs = h.clock.now - 30_000;
    h.auth.signInProvider = 'password';
    await h.session.unlinkSignInMethod('password');

    // No operationType came back (the installed-iOS case the
    // fallback exists for), but the token shows a Google sign-in
    // newer than the baseline: Google was proven.
    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      authTimeMs: h.clock.now,
      signInProvider: 'google.com',
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'unlink-password' });
    await next.session.resumePendingLink();
    expect(next.auth.calls).toEqual(['unlink:password']);
    expect(next.session.user?.providers).toEqual(['google.com']);
  });

  it('guest/local sessions cannot link or unlink', async () => {
    const h = makeHarness();
    await h.session.init();
    expect(h.session.status).toBe('signed-out');
    await expect(h.session.addPassword('new-secret')).rejects.toThrow(/No account is signed in/);
    await expect(h.session.unlinkSignInMethod('password')).rejects.toThrow(/No account is signed in/);
    await h.session.continueLocally();
    expect(h.session.status).toBe('local');
    await expect(h.session.linkGoogle('secret1')).rejects.toThrow(/No account is signed in/);
    expect(h.auth.calls).toEqual([]);
  });
});

describe('finishing after a redirect: terminal vs correctable errors', () => {
  async function armedAddPassword(h: Harness) {
    h.preferRedirect.value = true;
    h.auth.providers = ['google.com'];
    await h.session.init();
    await h.session.signInWithEmail('a@example.com', 'unused');
    await h.session.addPassword('new-secret');
    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
      authTimeMs: h.clock.now,
      signInProvider: 'google.com',
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'add-password' });
    return next;
  }

  it('credential-already-in-use stays on screen after the pending change clears', async () => {
    const h = makeHarness();
    const next = await armedAddPassword(h);
    next.auth.errors.set('linkPassword', err('auth/credential-already-in-use'));

    await expect(next.session.resumePendingLink('new-secret')).rejects.toMatchObject({
      code: 'auth/credential-already-in-use',
    });

    // The prompt is gone (pending cleared), so the reason must be
    // in linkNotice, where the notice dialog shows it until
    // dismissed — not only in the unmounted prompt's local error.
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(h.linkStore.intent).toBeNull();
    expect(next.session.snapshot.linkNotice).toMatch(/different account/);
    expect(next.session.snapshot.linkNotice).toMatch(/not merged/);
    expect(next.session.user?.providers).toEqual(['google.com']);
  });

  it('a password Firebase rejects keeps the pending change for correction', async () => {
    const h = makeHarness();
    const next = await armedAddPassword(h);

    // Local rule first, then Firebase's own rejection: both are
    // fixable in the prompt, so neither clears the pending change
    // nor leaves a notice behind.
    await expect(next.session.resumePendingLink('12345')).rejects.toThrow(
      /at least 6 characters/,
    );
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'add-password' });
    expect(next.session.snapshot.linkNotice).toBeNull();

    next.auth.errors.set('linkPassword', err('auth/weak-password'));
    await expect(next.session.resumePendingLink('new-secret')).rejects.toMatchObject({
      code: 'auth/weak-password',
    });
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'add-password' });
    expect(next.session.snapshot.linkNotice).toBeNull();
    expect(h.linkStore.intent).not.toBeNull();

    next.auth.errors.delete('linkPassword');
    await next.session.resumePendingLink('better-secret');
    expect(next.session.user?.providers).toEqual(['google.com', 'password']);
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(next.session.snapshot.linkNotice).toBeNull();
  });

  it('requires-recent-login on unlink clears the pending change with its reason kept', async () => {
    const h = makeHarness();
    h.preferRedirect.value = true;
    h.auth.providers = ['password', 'google.com'];
    h.auth.authTimeMs = h.clock.now - 30_000;
    h.auth.signInProvider = 'password';
    await h.session.init();
    await h.session.signInWithEmail('a@example.com', 'secret1');
    await h.session.unlinkSignInMethod('password');
    h.clock.now += 60_000;
    const next = h.respawn({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
      redirect: { error: null, errorCode: null, operationType: 'reauthenticate', uid: 'uid-a' },
      authTimeMs: h.clock.now,
      signInProvider: 'google.com',
    });
    await next.session.init();
    expect(next.session.snapshot.pendingLink).toMatchObject({ action: 'unlink-password' });
    next.auth.errors.set('unlink', err('auth/requires-recent-login'));

    await expect(next.session.resumePendingLink()).rejects.toMatchObject({
      code: 'auth/requires-recent-login',
    });
    expect(next.session.snapshot.pendingLink).toBeNull();
    expect(h.linkStore.intent).toBeNull();
    expect(next.session.snapshot.linkNotice).toMatch(/not changed/);
    expect(next.session.snapshot.linkNotice).toMatch(/sign in again/);
    expect(next.session.user?.providers).toEqual(['password', 'google.com']);
  });
});

describe('pending link intent', () => {
  it('round-trips through localStorage and drops malformed values', () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
      removeItem: (k: string) => void backing.delete(k),
    };
    const store = localStoragePendingLinkStore(storage);
    const intent = createPendingLinkIntent('uid-a', 'add-password', 1000);
    store.save(intent);
    expect(store.load()).toEqual(intent);
    backing.set([...backing.keys()][0], '{"v":1,"uid":"uid-a","action":"delete-everything"}');
    expect(store.load()).toBeNull();
    expect(backing.size).toBe(0);
  });

  it('unlink-password needs Google proof; add-password needs only recent auth', () => {
    const now = 1_700_000_000_000;
    const unlink = createPendingLinkIntent('uid-a', 'unlink-password', now, now - 30_000);
    const base = {
      intent: unlink,
      uid: 'uid-a',
      providers: ['password', 'google.com'],
      operationType: null,
      redirectUid: null,
      now: now + 60_000,
    };
    // Recent password auth after the intent: not Google proof.
    expect(
      evaluatePendingLink({ ...base, authTimeMs: now + 60_000, signInProvider: 'password' }).kind,
    ).toBe('not-confirmed');
    // Google auth that predates the baseline move: not fresh proof.
    expect(
      evaluatePendingLink({ ...base, authTimeMs: now - 30_000, signInProvider: 'google.com' }).kind,
    ).toBe('not-confirmed');
    // No baseline was readable: the token alone cannot prove it.
    const noBaseline = createPendingLinkIntent('uid-a', 'unlink-password', now);
    expect(
      evaluatePendingLink({
        ...base,
        intent: noBaseline,
        authTimeMs: now + 60_000,
        signInProvider: 'google.com',
      }).kind,
    ).toBe('not-confirmed');
    // Google auth newer than the baseline: proof, no redirect report needed.
    expect(
      evaluatePendingLink({ ...base, authTimeMs: now + 60_000, signInProvider: 'google.com' }).kind,
    ).toBe('resume');
    // Firebase's own redirect report is proof on its own.
    expect(
      evaluatePendingLink({
        ...base,
        operationType: 'reauthenticate',
        redirectUid: 'uid-a',
        authTimeMs: now + 60_000,
        signInProvider: 'password',
      }).kind,
    ).toBe('resume');
    // Add-password starts Google-only, so recent auth is Google auth.
    const add = createPendingLinkIntent('uid-a', 'add-password', now);
    expect(
      evaluatePendingLink({
        ...base,
        intent: add,
        providers: ['google.com'],
        authTimeMs: now + 60_000,
        signInProvider: null,
      }).kind,
    ).toBe('resume');
  });

  it('a completed Google link is reported even past the intent TTL', () => {
    const intent = createPendingLinkIntent('uid-a', 'link-google', 0);
    const outcome = evaluatePendingLink({
      intent,
      uid: 'uid-a',
      providers: ['password', 'google.com'],
      operationType: 'link',
      redirectUid: 'uid-a',
      authTimeMs: null,
      now: intent.expiresAt + 60_000,
    });
    expect(outcome.kind).toBe('linked');
  });
});

describe('FirebaseAuthProvider sign-in methods (SDK mocked)', () => {
  beforeEach(() => {
    for (const fn of Object.values(sdk)) fn.mockClear();
    fakeAuth.currentUser = fakeSdkUser;
  });

  it('linkGoogleWithPopup / Redirect call linkWithPopup / linkWithRedirect', async () => {
    const provider = new FirebaseAuthProvider();
    const user = await provider.linkGoogleWithPopup();
    expect(sdk.linkWithPopup).toHaveBeenCalledTimes(1);
    expect(sdk.linkWithPopup.mock.calls[0][0]).toBe(fakeSdkUser);
    expect(user.providers).toEqual(['password', 'google.com']);
    await provider.linkGoogleWithRedirect();
    expect(sdk.linkWithRedirect).toHaveBeenCalledTimes(1);
    expect(sdk.linkWithRedirect.mock.calls[0][0]).toBe(fakeSdkUser);
  });

  it('linkPassword links an EmailAuthProvider credential for the account email', async () => {
    const provider = new FirebaseAuthProvider();
    await provider.linkPassword('new-secret');
    expect(sdk.credential).toHaveBeenCalledWith('a@example.com', 'new-secret');
    expect(sdk.linkWithCredential).toHaveBeenCalledWith(fakeSdkUser, {
      email: 'a@example.com',
      password: 'new-secret',
    });
  });

  it('unlinkProvider and reauthenticateWithGoogle call unlink / reauthenticateWithPopup', async () => {
    const provider = new FirebaseAuthProvider();
    await provider.unlinkProvider('google.com');
    expect(sdk.unlink).toHaveBeenCalledWith(fakeSdkUser, 'google.com');
    await provider.reauthenticateWithGoogle();
    expect(sdk.reauthenticateWithPopup).toHaveBeenCalledTimes(1);
    expect(sdk.reauthenticateWithPopup.mock.calls[0][0]).toBe(fakeSdkUser);
  });

  it('refuses signed-out, and propagates credential-already-in-use unchanged', async () => {
    const provider = new FirebaseAuthProvider();
    fakeAuth.currentUser = null;
    await expect(provider.linkGoogleWithPopup()).rejects.toThrow(/No account is signed in/);
    await expect(provider.linkPassword('new-secret')).rejects.toThrow(/No account is signed in/);
    await expect(provider.unlinkProvider('password')).rejects.toThrow(/No account is signed in/);
    expect(sdk.linkWithPopup).not.toHaveBeenCalled();

    fakeAuth.currentUser = fakeSdkUser;
    const failure = err('auth/credential-already-in-use');
    sdk.linkWithPopup.mockRejectedValueOnce(failure);
    await expect(provider.linkGoogleWithPopup()).rejects.toBe(failure);
  });

  it('lastAuthProof reads auth_time and sign_in_provider from the ID token', async () => {
    const provider = new FirebaseAuthProvider();
    await expect(provider.lastAuthProof()).resolves.toEqual({
      authTimeMs: 1_700_000_000_000,
      signInProvider: 'google.com',
    });
    await expect(provider.lastAuthTime()).resolves.toBe(1_700_000_000_000);
    fakeAuth.currentUser = null;
    await expect(provider.lastAuthProof()).resolves.toEqual({
      authTimeMs: null,
      signInProvider: null,
    });
  });

  it('friendly messages: already-in-use, already-linked, account-exists points to Settings', () => {
    expect(friendlyAuthError(err('auth/provider-already-linked'))).toMatch(/already added/);
    expect(friendlyAuthError(err('auth/account-exists-with-different-credential'))).toMatch(
      /Settings/,
    );
    expect(friendlyAuthError(err('auth/no-such-provider'))).toMatch(/not on this account/);
  });
});
