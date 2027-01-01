/**
 * Email change while signed in (#278): the session must
 * re-authenticate with the current password before asking Firebase
 * to verify the new address, refuse Google-only accounts (their
 * address is owned by Google), validate the new address before any
 * network call, and leave the old address in place — snapshot and
 * known-accounts list — until verification actually completes. When
 * the verified address reaches the session, the known-accounts list
 * picks it up without reopening the collection (the uid, and so
 * sync, never changes). The Firebase provider must call the SDK's
 * verifyBeforeUpdateEmail (not updateEmail, which enumeration
 * protection blocks) on the signed-in user and let Firebase's errors
 * reach the caller. The SDK and the app config module are mocked,
 * so no network or real project is touched.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdkVerifyBeforeUpdateEmail = vi.fn(async () => {});
const fakeUser = { uid: 'uid-a', email: 'a@example.com' };
const fakeAuth: { currentUser: typeof fakeUser | null } = { currentUser: fakeUser };

vi.mock('firebase/auth', () => ({
  verifyBeforeUpdateEmail: (...args: unknown[]) => sdkVerifyBeforeUpdateEmail(...(args as [])),
}));

vi.mock('../src/firebase', () => ({
  getFirebaseAuth: async () => fakeAuth,
  isFirebaseConfigured: () => true,
}));

import { FirebaseAuthProvider, NO_REDIRECT, type AuthProvider, type AuthUser } from '../src/core/auth';
import { MemoryPersistence, type Persistence } from '../src/core/db';
import type { DeviceMetaLike, KnownAccount, StartupMode } from '../src/core/deviceMeta';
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

/** Controllable auth provider: one account, no network, no Firebase SDK. */
class FakeAuthProvider implements AuthProvider {
  configured = true;
  /** Providers on the signed-in user. */
  providers: string[] = ['password'];
  /** The account's current password; re-authentication checks it. */
  password = 'secret1';
  /** Every sensitive call, in order. */
  calls: string[] = [];
  /** When set, verifyBeforeUpdateEmail rejects with this. */
  verifyError: unknown = null;
  private current: AuthUser | null = null;
  private listeners = new Set<(u: AuthUser | null) => void>();

  async ready() {
    return this.current;
  }
  onAuthStateChanged(cb: (u: AuthUser | null) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  /** Simulates an auth-state event, e.g. a verified email arriving. */
  emit(user: AuthUser | null) {
    this.current = user;
    for (const cb of this.listeners) cb(user);
  }
  async signInWithEmail(email: string) {
    const u = { uid: `uid-${email}`, email, providers: this.providers };
    this.current = u;
    return u;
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
    if (this.providers.includes('password') && password !== this.password) {
      throw Object.assign(new Error('wrong password'), { code: 'auth/invalid-credential' });
    }
  }
  async updatePassword() {}
  async verifyBeforeUpdateEmail(newEmail: string) {
    this.calls.push(`verifyBeforeUpdateEmail:${newEmail}`);
    if (this.verifyError) throw this.verifyError;
    // Deliberately does not change the current user's email: the
    // change completes only when the verification link is opened.
  }
  async reauthenticateWithGoogleRedirect() {}
  async reauthenticateWithGoogle() {}
  async linkGoogleWithPopup(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async linkGoogleWithRedirect() {}
  async linkPassword(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async unlinkProvider(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async lastAuthProof() {
    return { authTimeMs: null, signInProvider: null };
  }
  async lastAuthTime() {
    return null;
  }
  async deleteUser() {
    this.current = null;
  }
  async checkRedirect() {
    return NO_REDIRECT;
  }
}

function makeSession(auth: FakeAuthProvider) {
  const stores = new Map<string, Persistence>();
  const meta = new MemoryDeviceMeta();
  const session = new AccountSession({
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
  });
  return { session, meta };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 20));

describe('AccountSession.changeEmail', () => {
  it('re-authenticates, then starts verification; old email stays until verified', async () => {
    const auth = new FakeAuthProvider();
    const { session, meta } = makeSession(auth);
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    const col = session.col;

    await session.changeEmail('secret1', '  new@example.com ');

    expect(auth.calls).toEqual([
      'reauthenticate:secret1',
      'verifyBeforeUpdateEmail:new@example.com',
    ]);
    // Pending verification: nothing about the account identity has
    // moved yet — snapshot, known-accounts list, and collection all
    // still belong to the old address and the same uid.
    expect(session.status).toBe('signed-in');
    expect(session.user).toEqual(user);
    expect(session.user?.email).toBe('a@example.com');
    expect(session.col).toBe(col);
    expect((await meta.getKnownAccounts()).map((a) => a.email)).toEqual(['a@example.com']);
  });

  it('a wrong current password aborts before any verification email, still signed in', async () => {
    const auth = new FakeAuthProvider();
    const { session } = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    await expect(session.changeEmail('wrong-password', 'new@example.com')).rejects.toMatchObject({
      code: 'auth/invalid-credential',
    });
    expect(auth.calls).toEqual(['reauthenticate:wrong-password']);
    expect(session.status).toBe('signed-in');
    expect(session.user?.email).toBe('a@example.com');
  });

  it('validates before any network call: empty current, invalid new, unchanged new', async () => {
    const auth = new FakeAuthProvider();
    const { session } = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    await expect(session.changeEmail('', 'new@example.com')).rejects.toThrow(/current password/);
    await expect(session.changeEmail('secret1', 'not-an-email')).rejects.toThrow(/valid email/);
    await expect(session.changeEmail('secret1', 'A@Example.com')).rejects.toThrow(
      /already your account email/,
    );
    expect(auth.calls).toEqual([]);
  });

  it('refuses a Google-only account without re-authenticating', async () => {
    const auth = new FakeAuthProvider();
    auth.providers = ['google.com'];
    const { session } = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('g@example.com', 'secret1');

    await expect(session.changeEmail('secret1', 'new@example.com')).rejects.toThrow(
      /managed by Google/,
    );
    expect(auth.calls).toEqual([]);
    expect(session.status).toBe('signed-in');
  });

  it('refuses when no account is signed in', async () => {
    const auth = new FakeAuthProvider();
    const { session } = makeSession(auth);
    await session.init();
    expect(session.status).toBe('signed-out');
    await expect(session.changeEmail('secret1', 'new@example.com')).rejects.toThrow(
      /No account is signed in/,
    );
    expect(auth.calls).toEqual([]);
  });

  it('propagates requires-recent-login and email-already-in-use, staying signed in', async () => {
    const auth = new FakeAuthProvider();
    const { session } = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    auth.verifyError = Object.assign(new Error('requires recent login'), {
      code: 'auth/requires-recent-login',
    });
    await expect(session.changeEmail('secret1', 'new@example.com')).rejects.toMatchObject({
      code: 'auth/requires-recent-login',
    });

    // With enumeration protection off Firebase reports a taken
    // address; with it on the call resolves and sends nothing, which
    // the UI wording covers. Either way the old email stands.
    auth.verifyError = Object.assign(new Error('email in use'), {
      code: 'auth/email-already-in-use',
    });
    await expect(session.changeEmail('secret1', 'taken@example.com')).rejects.toMatchObject({
      code: 'auth/email-already-in-use',
    });
    expect(session.status).toBe('signed-in');
    expect(session.user?.email).toBe('a@example.com');
  });

  it('a verified address arriving via the auth listener updates snapshot and known accounts', async () => {
    const auth = new FakeAuthProvider();
    const { session, meta } = makeSession(auth);
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    const col = session.col;
    await session.changeEmail('secret1', 'new@example.com');

    // The verification link was opened (here, another tab): Firebase
    // reports the same uid with the new address.
    auth.emit({ uid: user.uid, email: 'new@example.com', providers: ['password'] });
    await tick();

    expect(session.status).toBe('signed-in');
    expect(session.user?.email).toBe('new@example.com');
    // Same uid: the collection (and sync identity) is not reopened.
    expect(session.col).toBe(col);
    expect((await meta.getKnownAccounts()).map((a) => a.email)).toEqual(['new@example.com']);
  });
});

describe('FirebaseAuthProvider.verifyBeforeUpdateEmail', () => {
  beforeEach(() => {
    sdkVerifyBeforeUpdateEmail.mockClear();
    sdkVerifyBeforeUpdateEmail.mockResolvedValue(undefined);
    fakeAuth.currentUser = fakeUser;
  });

  it('calls the SDK verifyBeforeUpdateEmail with the signed-in user and the new email', async () => {
    const provider = new FirebaseAuthProvider();
    await provider.verifyBeforeUpdateEmail('new@example.com');
    expect(sdkVerifyBeforeUpdateEmail).toHaveBeenCalledTimes(1);
    expect(sdkVerifyBeforeUpdateEmail).toHaveBeenCalledWith(fakeUser, 'new@example.com');
  });

  it('propagates Firebase errors unchanged for the caller to map', async () => {
    const failure = Object.assign(new Error('invalid email'), { code: 'auth/invalid-email' });
    sdkVerifyBeforeUpdateEmail.mockRejectedValue(failure);
    const provider = new FirebaseAuthProvider();
    await expect(provider.verifyBeforeUpdateEmail('bad')).rejects.toBe(failure);
  });

  it('refuses when nobody is signed in, without calling the SDK', async () => {
    fakeAuth.currentUser = null;
    const provider = new FirebaseAuthProvider();
    await expect(provider.verifyBeforeUpdateEmail('new@example.com')).rejects.toThrow(
      /No account is signed in/,
    );
    expect(sdkVerifyBeforeUpdateEmail).not.toHaveBeenCalled();
  });
});
