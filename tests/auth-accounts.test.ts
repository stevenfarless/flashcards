import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { accountDbName, isValidEmail, LEGACY_DB_NAME, passwordError } from '../src/core/accounts';
import { friendlyAuthError, NO_REDIRECT, type AuthProvider, type AuthUser } from '../src/core/auth';
import type { DeviceMetaLike, KnownAccount, StartupMode } from '../src/core/deviceMeta';
import { Collection } from '../src/core/collection';
import { IdbPersistence, MemoryPersistence, type Persistence, type StoreName } from '../src/core/db';
import { AccountSession } from '../src/ui/session';
import { FirestoreSyncClient } from '../src/sync/firestoreTransport';
import type { FirestoreBackend } from '../src/sync/firestoreBackend';
import { NT_BASIC } from '../src/core/notetypes';
import { shouldShowOnboarding } from '../src/core/sampleDeck';

/** In-memory stand-in for the device-level meta store. */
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

/** Controllable auth provider: two accounts, no network, no Firebase SDK. */
class FakeAuthProvider implements AuthProvider {
  configured = true;
  /** Addresses a password-reset email was requested for (#276). */
  resetRequests: string[] = [];
  /** When set, sendPasswordReset rejects with this. */
  resetError: unknown = null;
  private users = new Map<string, AuthUser>();
  private current: AuthUser | null = null;
  private listeners = new Set<(u: AuthUser | null) => void>();

  async ready() {
    return this.current;
  }
  onAuthStateChanged(cb: (u: AuthUser | null) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit() {
    for (const l of this.listeners) l(this.current);
  }
  async signInWithEmail(email: string) {
    const u = this.users.get(email);
    if (!u) throw Object.assign(new Error('no such user'), { code: 'auth/invalid-credential' });
    this.current = u;
    this.emit();
    return u;
  }
  async signUpWithEmail(email: string) {
    const u = { uid: `uid-${email}`, email };
    this.users.set(email, u);
    this.current = u;
    this.emit();
    return u;
  }
  async signInWithGoogle() {
    throw new Error('Google sign-in is not available in tests');
  }
  async sendPasswordReset(email: string) {
    this.resetRequests.push(email);
    if (this.resetError) throw this.resetError;
  }
  async signOut() {
    this.current = null;
    this.emit();
  }
  async updatePassword() {}
  async verifyBeforeUpdateEmail() {}
  async reauthenticate() {}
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
    if (!this.current) throw new Error('No account is signed in');
    this.current = null;
    this.emit();
  }
  async checkRedirect() {
    return NO_REDIRECT;
  }
  /** Simulates signing out in another tab. */
  simulateExternalSignOut() {
    this.current = null;
    this.emit();
  }
}

class FailingPersistence extends MemoryPersistence {
  failWrites = false;
  override async write(
    puts: Map<StoreName, Map<IDBValidKey, unknown>>,
    dels: Map<StoreName, Set<IDBValidKey>>,
  ) {
    if (this.failWrites) throw new Error('simulated write failure');
    return super.write(puts, dels);
  }
}

interface Harness {
  session: AccountSession;
  auth: FakeAuthProvider;
  meta: MemoryDeviceMeta;
  stores: Map<string, Persistence>;
}

function makeHarness(): Harness {
  const auth = new FakeAuthProvider();
  const meta = new MemoryDeviceMeta();
  const stores = new Map<string, Persistence>();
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
  });
  return { session, auth, meta, stores };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function addDeckWithNote(col: Collection, deckName: string) {
  const deck = col.getOrCreateDeck(deckName);
  col.addNote(NT_BASIC, [`q-${deckName}`, `a-${deckName}`], [], deck.id);
  await col.flush();
  return deck;
}

describe('accountDbName', () => {
  it('is stable per uid, distinct per account, and never contains the raw uid', async () => {
    const a1 = await accountDbName('user-aaa');
    const a2 = await accountDbName('user-aaa');
    const b = await accountDbName('user-bbb');
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1.startsWith('anki-web-')).toBe(true);
    expect(a1).not.toContain('user-aaa');
    expect(a1).not.toBe(LEGACY_DB_NAME);
  });
});

describe('auth form validation', () => {
  it('accepts well-formed emails and rejects the rest', () => {
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('  spaced@example.com ')).toBe(true);
    for (const bad of ['', 'plain', 'a@b', 'a b@c.co', '@x.co']) expect(isValidEmail(bad)).toBe(false);
  });

  it('requires a 6-character password', () => {
    expect(passwordError('12345')).toBe('Password must be at least 6 characters.');
    expect(passwordError('123456')).toBeNull();
  });
});

describe('friendlyAuthError', () => {
  it('maps common Firebase codes and falls back to the raw message', () => {
    expect(friendlyAuthError({ code: 'auth/invalid-credential' })).toBe('Wrong email or password.');
    expect(friendlyAuthError({ code: 'auth/email-already-in-use' })).toContain('Sign in instead');
    expect(friendlyAuthError({ code: 'auth/nope', message: 'raw text' })).toBe('raw text');
    expect(friendlyAuthError(new Error('boom'))).toBe('boom');
  });
});

describe('AccountSession', () => {
  it('keeps two accounts on one device in separate collections', async () => {
    const { session } = makeHarness();
    await session.init();
    expect(session.status).toBe('signed-out');

    const userA = await session.signUpWithEmail('a@example.com', 'secret1');
    expect(session.status).toBe('signed-in');
    const colA = session.col;
    await addDeckWithNote(colA, 'A-deck');
    expect(colA.sortedDecks().map((d) => d.name)).toContain('A-deck');

    await session.signOut();
    expect(session.status).toBe('signed-out');
    // The old collection object is disposed: no account data remains in it.
    expect(colA.decks.size).toBe(0);
    expect(colA.cards.size).toBe(0);
    expect(session.col).not.toBe(colA);
    // The placeholder shows only the built-in Default deck, never A's decks.
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);

    await session.signUpWithEmail('b@example.com', 'secret1');
    const colB = session.col;
    expect(colB.sortedDecks().map((d) => d.name)).toEqual(['Default']);
    await addDeckWithNote(colB, 'B-deck');

    await session.signOut();
    await session.signInWithEmail('a@example.com', 'secret1');
    expect(session.user).toEqual(userA);
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
    expect(session.col.sortedDecks().map((d) => d.name)).not.toContain('B-deck');
  });

  it('sign-out from another tab drops the collection', async () => {
    const { session, auth } = makeHarness();
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    auth.simulateExternalSignOut();
    await sleep(10);
    expect(session.status).toBe('signed-out');
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);
  });

  it('migrates the pre-auth local collection once, to the first account, and keeps the legacy copy', async () => {
    const { session, meta, stores } = makeHarness();
    // Pre-auth local data in the legacy database.
    const legacyPersistence = new MemoryPersistence();
    stores.set(LEGACY_DB_NAME, legacyPersistence);
    const legacy = new Collection(legacyPersistence);
    await legacy.load();
    await addDeckWithNote(legacy, 'Legacy-deck');

    await session.init();
    const userA = await session.signUpWithEmail('a@example.com', 'secret1');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('Legacy-deck');
    expect(await meta.getLegacyMigratedTo()).toBe(userA.uid);

    // The legacy database is untouched: still readable as a backup.
    const legacyAgain = new Collection(stores.get(LEGACY_DB_NAME)!);
    await legacyAgain.load();
    expect(legacyAgain.sortedDecks().map((d) => d.name)).toContain('Legacy-deck');

    // A second account starts empty and does not re-migrate.
    await session.signOut();
    await session.signUpWithEmail('b@example.com', 'secret1');
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);
    expect(await meta.getLegacyMigratedTo()).toBe(userA.uid);

    // Signing back into A still shows the migrated decks, exactly once.
    await session.signOut();
    await session.signInWithEmail('a@example.com', 'secret1');
    expect(session.col.sortedDecks().filter((d) => d.name === 'Legacy-deck')).toHaveLength(1);
  });

  it('migrates media with the pre-auth collection (IdbPersistence loads media lazily)', async () => {
    // Real IndexedDB via fake-indexeddb: IdbPersistence.loadAll() returns []
    // for media, so a MemoryPersistence-backed test would mask a migration
    // that drops blobs. Regression test for the first-sign-in media loss.
    const auth = new FakeAuthProvider();
    const meta = new MemoryDeviceMeta();
    const session = new AccountSession({
      authProvider: auth,
      deviceMetaStore: meta,
      // Fresh persistence per open, as in production: the session
      // closes a database on teardown (#341 startup opens the guest
      // collection before sign-up), and a closed IdbPersistence must
      // never be handed back out. Rows still share by database name.
      createPersistence: (name) => new IdbPersistence(name),
    });
    // Pre-auth local data, including a media blob, in the legacy database.
    const legacyPersistence = new IdbPersistence(LEGACY_DB_NAME);
    const legacy = new Collection(legacyPersistence);
    await legacy.load();
    await addDeckWithNote(legacy, 'Legacy-deck');
    await legacy.putMedia('pic.png', new Blob(['fake-png-bytes'], { type: 'image/png' }));
    await legacy.flush();
    await legacyPersistence.close();

    await session.init();
    const userA = await session.signUpWithEmail('media@example.com', 'secret1');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('Legacy-deck');
    expect(await meta.getLegacyMigratedTo()).toBe(userA.uid);
    // The migrated account keeps the blob: mediaNames lists it and
    // getMedia() returns its bytes, so cards referencing it still render.
    expect(session.col.mediaNames.has('pic.png')).toBe(true);
    const blob = await session.col.getMedia('pic.png');
    expect(blob).toBeDefined();
    expect(await blob!.text()).toBe('fake-png-bytes');

    // The legacy database is untouched: the blob is still there as a backup.
    const legacyCheck = new IdbPersistence(LEGACY_DB_NAME);
    expect(await legacyCheck.getMedia('pic.png')).toBeDefined();
    await legacyCheck.close();
  });

  it('wipe() is scoped to the signed-in account', async () => {
    const { session } = makeHarness();
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    await session.signOut();
    await session.signUpWithEmail('b@example.com', 'secret1');
    await addDeckWithNote(session.col, 'B-deck');
    await session.signOut();

    await session.signInWithEmail('a@example.com', 'secret1');
    await session.col.wipe();
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);

    await session.signOut();
    await session.signInWithEmail('b@example.com', 'secret1');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('B-deck');
  });

  it('a failed flush aborts sign-out instead of discarding unflushed changes', async () => {
    const auth = new FakeAuthProvider();
    const meta = new MemoryDeviceMeta();
    const stores = new Map<string, Persistence>();
    const failing = new FailingPersistence();
    const session = new AccountSession({
      authProvider: auth,
      deviceMetaStore: meta,
      createPersistence: (name) => {
        if (name === LEGACY_DB_NAME) return stores.get(name) ?? new MemoryPersistence();
        let p = stores.get(name);
        if (!p) {
          p = failing;
          stores.set(name, p);
        }
        return p;
      },
    });
    await session.init();
    await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    failing.failWrites = true;
    // Queue an unflushed change, then sign out: the flush fails.
    session.col.getOrCreateDeck('Unflushed-deck');
    await expect(session.signOut()).rejects.toThrow('simulated write failure');
    expect(session.status).toBe('signed-in');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('Unflushed-deck');

    failing.failWrites = false;
    await session.signOut();
    expect(session.status).toBe('signed-out');
  });

  it('runs local-only when Firebase is unconfigured, and showAuthScreen is a no-op', async () => {
    const meta = new MemoryDeviceMeta();
    const stores = new Map<string, Persistence>();
    const session = new AccountSession({
      authProvider: null,
      deviceMetaStore: meta,
      createPersistence: (name) => {
        let p = stores.get(name);
        if (!p) {
          p = new MemoryPersistence();
          stores.set(name, p);
        }
        return p;
      },
    });
    await session.init();
    expect(session.status).toBe('local');
    expect(session.authConfigured).toBe(false);
    // Guest/local sessions get the local-only client, never a network
    // transport (#38).
    expect(session.syncClient.kind).toBe('local');
    expect(session.syncClient.status.state).toBe('disabled');
    await addDeckWithNote(session.col, 'Local-deck');
    await session.showAuthScreen();
    expect(session.status).toBe('local');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('Local-deck');
  });

  // Startup route (#341): a returning guest lands on their decks, a
  // new device on the sign-in screen, a signed-in device on its
  // account. A "relaunch" is a fresh AccountSession over the same
  // auth provider, device meta, and databases.
  function relaunch(h: Harness): AccountSession {
    return new AccountSession({
      authProvider: h.auth,
      deviceMetaStore: h.meta,
      createPersistence: (name) => {
        let p = h.stores.get(name);
        if (!p) {
          p = new MemoryPersistence();
          h.stores.set(name, p);
        }
        return p;
      },
    });
  }

  async function seedGuestDeck(h: Harness, deckName: string) {
    const legacyPersistence = new MemoryPersistence();
    h.stores.set(LEGACY_DB_NAME, legacyPersistence);
    const legacy = new Collection(legacyPersistence);
    await legacy.load();
    await addDeckWithNote(legacy, deckName);
  }

  it('relaunch lands a returning guest on their decks, not the sign-in screen (#341)', async () => {
    const h = makeHarness();
    await seedGuestDeck(h, 'Guest-deck');
    // A previously signed-in account is known on this device, as in
    // the report, and no startup choice was ever recorded.
    await h.meta.recordAccount('uid-old', 'old@example.com');
    expect(h.meta.startupMode).toBeNull();

    await h.session.init();
    expect(h.session.status).toBe('local');
    expect(h.session.col.sortedDecks().map((d) => d.name)).toContain('Guest-deck');
    expect(h.meta.startupMode).toBe('local');

    const again = relaunch(h);
    await again.init();
    expect(again.status).toBe('local');
    expect(again.col.sortedDecks().map((d) => d.name)).toContain('Guest-deck');
  });

  it('a genuinely new device still gets the sign-in screen, then onboarding (#341)', async () => {
    const h = makeHarness();
    await h.session.init();
    expect(h.session.status).toBe('signed-out');

    await h.session.continueLocally();
    expect(h.session.status).toBe('local');
    expect(shouldShowOnboarding(h.session.col)).toBe(true);
    expect(h.meta.startupMode).toBe('local');

    // The recorded guest choice survives relaunch even while the
    // collection is still empty, and onboarding still shows.
    const again = relaunch(h);
    await again.init();
    expect(again.status).toBe('local');
    expect(shouldShowOnboarding(again.col)).toBe(true);
  });

  it('a defaults-only local database is not a returning guest (#341)', async () => {
    const h = makeHarness();
    // Opening the local collection once persists only built-in
    // defaults (Default deck/config, built-in note types).
    const legacyPersistence = new MemoryPersistence();
    h.stores.set(LEGACY_DB_NAME, legacyPersistence);
    const legacy = new Collection(legacyPersistence);
    await legacy.load();
    await legacy.flush();

    await h.session.init();
    expect(h.session.status).toBe('signed-out');
  });

  it('a renamed Default deck still marks a returning guest (#341)', async () => {
    const h = makeHarness();
    const legacyPersistence = new MemoryPersistence();
    h.stores.set(LEGACY_DB_NAME, legacyPersistence);
    const legacy = new Collection(legacyPersistence);
    await legacy.load();
    legacy.renameDeck(1, 'My deck');
    await legacy.flush();

    await h.session.init();
    expect(h.session.status).toBe('local');
    expect(h.session.col.sortedDecks().map((d) => d.name)).toContain('My deck');
  });

  it('relaunch restores a signed-in account to its decks (#341)', async () => {
    const h = makeHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(h.session.col, 'A-deck');
    expect(h.meta.startupMode).toBe('auth');

    const again = relaunch(h);
    await again.init();
    expect(again.status).toBe('signed-in');
    expect(again.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
  });

  it('explicit sign-out relaunches to the sign-in screen, guest data intact (#341)', async () => {
    const h = makeHarness();
    await seedGuestDeck(h, 'Guest-deck');
    await h.session.init();
    expect(h.session.status).toBe('local');

    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await h.session.signOut();
    expect(h.session.status).toBe('signed-out');
    expect(h.meta.startupMode).toBe('auth');

    const again = relaunch(h);
    await again.init();
    expect(again.status).toBe('signed-out');
    expect(again.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);

    // The guest collection was never deleted: continuing as a guest
    // brings it back, and the next relaunch stays with the guest.
    await again.continueLocally();
    expect(again.status).toBe('local');
    expect(again.col.sortedDecks().map((d) => d.name)).toContain('Guest-deck');
    const third = relaunch(h);
    await third.init();
    expect(third.status).toBe('local');
    expect(third.col.sortedDecks().map((d) => d.name)).toContain('Guest-deck');
  });

  it('asking for the sign-in screen relaunches there until a choice is made (#341)', async () => {
    const h = makeHarness();
    await seedGuestDeck(h, 'Guest-deck');
    await h.session.init();
    expect(h.session.status).toBe('local');

    await h.session.showAuthScreen();
    expect(h.session.status).toBe('signed-out');
    expect(h.meta.startupMode).toBe('auth');

    const again = relaunch(h);
    await again.init();
    expect(again.status).toBe('signed-out');

    await again.continueLocally();
    expect(again.status).toBe('local');
    expect(again.col.sortedDecks().map((d) => d.name)).toContain('Guest-deck');
  });

  it('a failed sign-in redirect still lands on the sign-in screen with its error (#341)', async () => {
    const h = makeHarness();
    await seedGuestDeck(h, 'Guest-deck');
    h.auth.checkRedirect = async () => ({
      error: 'Google sign-in failed.',
      errorCode: 'auth/unknown',
      operationType: null,
      uid: null,
    });
    await h.session.init();
    expect(h.session.status).toBe('signed-out');
    expect(h.session.snapshot.authError).toBe('Google sign-in failed.');
  });

  it('requests a password reset for the trimmed address (#276)', async () => {
    const { session, auth } = makeHarness();
    await session.init();
    await session.requestPasswordReset('  a@example.com ');
    expect(auth.resetRequests).toEqual(['a@example.com']);
    // Requesting a reset signs nobody in and opens no collection.
    expect(session.status).toBe('signed-out');
    expect(session.user).toBeNull();
  });

  it('resolves a reset for an unknown address exactly like a known one (#276)', async () => {
    const { session, auth } = makeHarness();
    await session.init();
    // Firebase returns auth/user-not-found when the project's
    // email-enumeration protection is off; surfacing it would reveal
    // that no account exists, so the session swallows that one code.
    auth.resetError = Object.assign(new Error('no such user'), { code: 'auth/user-not-found' });
    await expect(session.requestPasswordReset('nobody@example.com')).resolves.toBeUndefined();
    expect(auth.resetRequests).toEqual(['nobody@example.com']);
  });

  it('propagates reset failures other than unknown-address (#276)', async () => {
    const { session, auth } = makeHarness();
    await session.init();
    for (const code of ['auth/network-request-failed', 'auth/too-many-requests', 'auth/invalid-email']) {
      auth.resetError = Object.assign(new Error(code), { code });
      await expect(session.requestPasswordReset('a@example.com')).rejects.toMatchObject({ code });
    }
  });
});

describe('FirestoreSyncClient.stop', () => {
  it('discards an in-flight sync instead of applying it after sign-out', async () => {
    const col = new Collection(new MemoryPersistence());
    await col.load();
    await addDeckWithNote(col, 'Sync-deck');
    expect(col.syncJournal.size).toBeGreaterThan(0);

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // The backend factory is gated, so the run is still in flight when
    // stop() lands; the backend itself is never reached.
    const client = new FirestoreSyncClient(col, 'user-1', {
      backend: async () => {
        await gate;
        return {} as FirestoreBackend;
      },
    });
    const running = client.sync();
    client.stop();
    release();
    await running;
    // Nothing was pushed or acked: the journal is intact.
    expect(col.syncJournal.size).toBeGreaterThan(0);
    expect(client.status.state).toBe('disabled');
    // A stopped client never starts another run.
    await client.sync();
    expect(client.status.state).toBe('disabled');
  });
});
