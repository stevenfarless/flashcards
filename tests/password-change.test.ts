/**
 * Password change while signed in (#277): the session must
 * re-authenticate with the current password before calling
 * updatePassword, refuse Google-only accounts (adding a password to
 * one is linking, #280), hold the new password to the sign-up rule,
 * and leave the session signed in either way. The Firebase provider
 * must call the SDK's updatePassword on the signed-in user and let
 * Firebase's errors reach the caller. The SDK and the app config
 * module are mocked, so no network or real project is touched.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdkUpdatePassword = vi.fn(async () => {});
const fakeUser = { uid: 'uid-a', email: 'a@example.com' };
const fakeAuth: { currentUser: typeof fakeUser | null } = { currentUser: fakeUser };

vi.mock('firebase/auth', () => ({
  updatePassword: (...args: unknown[]) => sdkUpdatePassword(...(args as [])),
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
  /** When set, updatePassword rejects with this. */
  updateError: unknown = null;
  private current: AuthUser | null = null;
  private listeners = new Set<(u: AuthUser | null) => void>();

  async ready() {
    return this.current;
  }
  onAuthStateChanged(cb: (u: AuthUser | null) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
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
  async updatePassword(newPassword: string) {
    this.calls.push(`updatePassword:${newPassword}`);
    if (this.updateError) throw this.updateError;
    if (newPassword.length < 6) {
      throw Object.assign(new Error('weak password'), { code: 'auth/weak-password' });
    }
    this.password = newPassword;
  }
  async verifyBeforeUpdateEmail() {}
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

function makeSession(auth: FakeAuthProvider): AccountSession {
  const stores = new Map<string, Persistence>();
  return new AccountSession({
    authProvider: auth,
    deviceMetaStore: new MemoryDeviceMeta(),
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
}

describe('AccountSession.changePassword', () => {
  it('re-authenticates with the current password, then updates, staying signed in', async () => {
    const auth = new FakeAuthProvider();
    const session = makeSession(auth);
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    const col = session.col;

    await session.changePassword('secret1', 'new-secret');

    expect(auth.calls).toEqual(['reauthenticate:secret1', 'updatePassword:new-secret']);
    expect(auth.password).toBe('new-secret');
    // The session, account, and collection are untouched by the change.
    expect(session.status).toBe('signed-in');
    expect(session.user).toEqual(user);
    expect(session.col).toBe(col);
  });

  it('a wrong current password aborts before updatePassword, still signed in', async () => {
    const auth = new FakeAuthProvider();
    const session = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    await expect(session.changePassword('wrong-password', 'new-secret')).rejects.toMatchObject({
      code: 'auth/invalid-credential',
    });
    expect(auth.calls).toEqual(['reauthenticate:wrong-password']);
    expect(auth.password).toBe('secret1');
    expect(session.status).toBe('signed-in');
  });

  it('validates before any network call: empty current, short new, unchanged new', async () => {
    const auth = new FakeAuthProvider();
    const session = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    await expect(session.changePassword('', 'new-secret')).rejects.toThrow(/current password/);
    await expect(session.changePassword('secret1', '12345')).rejects.toThrow(/at least 6 characters/);
    await expect(session.changePassword('secret1', 'secret1')).rejects.toThrow(/different/);
    expect(auth.calls).toEqual([]);
    expect(auth.password).toBe('secret1');
  });

  it('refuses a Google-only account without re-authenticating or adding a password', async () => {
    const auth = new FakeAuthProvider();
    auth.providers = ['google.com'];
    const session = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('g@example.com', 'secret1');

    await expect(session.changePassword('secret1', 'new-secret')).rejects.toThrow(/sign in with Google/);
    // No Google re-authentication popup and no updatePassword: either
    // would silently add a password provider to the account (#280).
    expect(auth.calls).toEqual([]);
    expect(session.status).toBe('signed-in');
  });

  it('refuses when no account is signed in', async () => {
    const auth = new FakeAuthProvider();
    const session = makeSession(auth);
    await session.init();
    expect(session.status).toBe('signed-out');
    await expect(session.changePassword('secret1', 'new-secret')).rejects.toThrow(/No account is signed in/);
    expect(auth.calls).toEqual([]);
  });

  it('propagates requires-recent-login from updatePassword and stays signed in', async () => {
    const auth = new FakeAuthProvider();
    auth.updateError = Object.assign(new Error('requires recent login'), {
      code: 'auth/requires-recent-login',
    });
    const session = makeSession(auth);
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');

    await expect(session.changePassword('secret1', 'new-secret')).rejects.toMatchObject({
      code: 'auth/requires-recent-login',
    });
    expect(auth.calls).toEqual(['reauthenticate:secret1', 'updatePassword:new-secret']);
    expect(auth.password).toBe('secret1');
    expect(session.status).toBe('signed-in');
  });
});

describe('FirebaseAuthProvider.updatePassword', () => {
  beforeEach(() => {
    sdkUpdatePassword.mockClear();
    sdkUpdatePassword.mockResolvedValue(undefined);
    fakeAuth.currentUser = fakeUser;
  });

  it('calls the SDK updatePassword with the signed-in user and the new password', async () => {
    const provider = new FirebaseAuthProvider();
    await provider.updatePassword('new-secret');
    expect(sdkUpdatePassword).toHaveBeenCalledTimes(1);
    expect(sdkUpdatePassword).toHaveBeenCalledWith(fakeUser, 'new-secret');
  });

  it('propagates Firebase errors unchanged for the caller to map', async () => {
    const failure = Object.assign(new Error('weak password'), { code: 'auth/weak-password' });
    sdkUpdatePassword.mockRejectedValue(failure);
    const provider = new FirebaseAuthProvider();
    await expect(provider.updatePassword('123456')).rejects.toBe(failure);
  });

  it('refuses when nobody is signed in, without calling the SDK', async () => {
    fakeAuth.currentUser = null;
    const provider = new FirebaseAuthProvider();
    await expect(provider.updatePassword('new-secret')).rejects.toThrow(/No account is signed in/);
    expect(sdkUpdatePassword).not.toHaveBeenCalled();
  });
});
