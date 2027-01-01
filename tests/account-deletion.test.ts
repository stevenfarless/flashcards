/**
 * Account deletion tests (issues #35, #249, #252).
 *
 * FirestoreSyncClient.deleteAccountData() against a small in-memory
 * backend, and AccountSession.deleteAccount() end to end with a fake
 * auth provider: re-authentication before anything destructive,
 * subtree deletion, Auth user deletion, local database deletion, and
 * known-account removal — plus the abort paths, where a failure must
 * leave the account signed in with its local data intact. The Google
 * redirect path (#252) is covered by modelling the return load as a
 * fresh session over the same device state.
 *
 * Live deletion against real Firestore is verified separately (see
 * docs/firebase-sync.md); the installed-iOS redirect round trip still
 * needs a real iPhone (#252).
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { accountDbName, LEGACY_DB_NAME } from '../src/core/accounts';
import {
  friendlyAuthError,
  NO_REDIRECT,
  type AuthProvider,
  type AuthUser,
  type RedirectOutcome,
} from '../src/core/auth';
import {
  createPendingDeletionIntent,
  evaluatePendingDeletion,
  isAuthRecentForIntent,
  localStoragePendingDeletionStore,
  PENDING_DELETION_KEY,
  PENDING_DELETION_TTL_MS,
  RECENT_AUTH_WINDOW_MS,
  type PendingDeletionStore,
} from '../src/core/pendingDeletion';
import { isStandaloneIosEnv } from '../src/ui/install';
import type { DeviceMetaLike, KnownAccount, StartupMode } from '../src/core/deviceMeta';
import { Collection } from '../src/core/collection';
import { MemoryPersistence, type Persistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { CardState, type Card } from '../src/core/types';
import { FirestoreTransportError, type FirestoreBackend, type FirestoreDocSnapshot, type PageQuery } from '../src/sync/firestoreBackend';
import { FirestoreSyncClient } from '../src/sync/firestoreTransport';
import { LocalSyncClient } from '../src/sync/client';
import { AccountSession } from '../src/ui/session';

const NOW = new Date(2026, 9, 29, 12, 0, 0).getTime();
const MIN = 60_000;

/* ------------------------------------------------------------------ */
/* Minimal in-memory Firestore backend                                 */
/* ------------------------------------------------------------------ */

type StoredDoc = { data: Record<string, unknown>; receivedAtMs: number };

class MapBackend implements FirestoreBackend {
  private docs = new Map<string, Map<string, StoredDoc>>();
  failDeletesWith: Error | null = null;
  /** When true, deleteDocs silently deletes nothing (docs keep reappearing). */
  ignoreDeletes = false;
  private seq = 0;

  private coll(name: string): Map<string, StoredDoc> {
    let map = this.docs.get(name);
    if (!map) {
      map = new Map();
      this.docs.set(name, map);
    }
    return map;
  }

  docCount(): number {
    let n = 0;
    for (const map of this.docs.values()) n += map.size;
    return n;
  }

  has(collection: string, id: string): boolean {
    return this.coll(collection).has(id);
  }

  async writeEvents(docs: { id: string; data: Record<string, unknown> }[]): Promise<void> {
    for (const d of docs) this.coll('events').set(d.id, { data: structuredClone(d.data), receivedAtMs: NOW + this.seq++ });
  }

  async getEventDocs(ids: string[]): Promise<Map<string, FirestoreDocSnapshot | null>> {
    const out = new Map<string, FirestoreDocSnapshot | null>();
    for (const id of ids) {
      const doc = this.coll('events').get(id);
      out.set(id, doc ? { id, data: doc.data, receivedAtMs: doc.receivedAtMs } : null);
    }
    return out;
  }

  async getDoc(collection: string, id: string): Promise<FirestoreDocSnapshot | null> {
    const doc = this.coll(collection).get(id);
    return doc ? { id, data: doc.data, receivedAtMs: doc.receivedAtMs } : null;
  }

  async writeRecords(collection: string, docs: { id: string; data: Record<string, unknown> }[]): Promise<void> {
    for (const d of docs) this.coll(collection).set(d.id, { data: structuredClone(d.data), receivedAtMs: NOW + this.seq++ });
  }

  async deleteDocs(collection: string, ids: string[]): Promise<void> {
    if (this.failDeletesWith) throw this.failDeletesWith;
    if (this.ignoreDeletes) return;
    const map = this.coll(collection);
    for (const id of ids) map.delete(id);
  }

  async queryCollection(collection: string, q: PageQuery): Promise<FirestoreDocSnapshot[]> {
    const map = this.coll(collection);
    let docs = [...map.entries()].map(([id, s]) => ({ id, data: s.data, receivedAtMs: s.receivedAtMs }));
    docs.sort((a, b) => (a.receivedAtMs ?? -1) - (b.receivedAtMs ?? -1) || a.id.localeCompare(b.id));
    if (q.startAfter) {
      const fromMs = (q.startAfter.receivedAtMs ?? 0) - q.lookbackMs;
      docs = docs.filter(
        (d) =>
          (d.receivedAtMs ?? -1) > fromMs ||
          ((d.receivedAtMs ?? -1) === fromMs && (q.lookbackMs > 0 || d.id > q.startAfter!.id)),
      );
    }
    return docs.slice(0, q.limit);
  }

  async queryEventsByDevice(deviceId: string, sequences: number[]): Promise<FirestoreDocSnapshot[]> {
    const wanted = new Set(sequences);
    return [...this.coll('events').values()]
      .filter((s) => s.data.deviceId === deviceId && wanted.has(s.data.deviceSequence as number))
      .map((s) => ({ id: s.data.eventId as string, data: s.data, receivedAtMs: s.receivedAtMs }));
  }
}

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

async function makeCollection() {
  const persistence = new MemoryPersistence();
  const col = new Collection(persistence);
  col.clock = () => NOW;
  await col.load();
  const deck = col.getOrCreateDeck('Sync');
  const note = col.addNote(NT_BASIC, ['question', 'answer'], [], deck.id);
  const card = col.cardsOfNote(note.id)[0];
  col.bulk('Prepare review card', (api) => {
    api.putCard({
      ...card,
      state: CardState.Review,
      due: col.today,
      ivl: 10,
      ease: 2.5,
      reps: 5,
      stability: 10,
      difficulty: 5,
      lastReview: NOW - 10 * 24 * 60 * MIN,
    });
  });
  await col.flush();
  return { col, deck, card: col.cards.get(card.id)!, persistence };
}

interface Device {
  col: Collection;
  client: FirestoreSyncClient;
  deck: ReturnType<Collection['getOrCreateDeck']>;
  card: Card;
}

async function makeDevice(backend: MapBackend, uid = 'user-1'): Promise<Device> {
  const { col, deck, card } = await makeCollection();
  const client = new FirestoreSyncClient(col, uid, { backend, now: () => NOW, random: () => 0.5 });
  return { col, client, deck, card };
}

async function answer(device: Device, rating: 1 | 2 | 3 | 4) {
  await device.col.answer(device.card.id, rating, 0);
  const current = device.col.cards.get(device.card.id);
  if (current) device.card = current;
}

/* ------------------------------------------------------------------ */
/* deleteAccountData                                                   */
/* ------------------------------------------------------------------ */

describe('FirestoreSyncClient.deleteAccountData', () => {
  it('removes every document in the user subtree and reports the count', async () => {
    const backend = new MapBackend();
    const a = await makeDevice(backend);
    await answer(a, 3);
    await a.client.sync();
    expect(a.client.status.state).toBe('idle');
    const before = backend.docCount();
    expect(before).toBeGreaterThan(0);
    expect(backend.has('events', [...a.col.events.values()][0].eventId)).toBe(true);

    a.client.stop();
    const deleted = await a.client.deleteAccountData();
    expect(deleted).toBe(before);
    expect(backend.docCount()).toBe(0);
    // A second pass finds nothing.
    expect(await a.client.deleteAccountData()).toBe(0);
  });

  it('refuses to run while the sync client is still running', async () => {
    const backend = new MapBackend();
    const a = await makeDevice(backend);
    await expect(a.client.deleteAccountData()).rejects.toThrow(/stop/i);
  });

  it('throws when documents remain after the final pass', async () => {
    const backend = new MapBackend();
    const a = await makeDevice(backend);
    await answer(a, 3);
    await a.client.sync();
    const before = backend.docCount();
    expect(before).toBeGreaterThan(0);
    // Deletes silently do nothing, so every pass still finds docs.
    backend.ignoreDeletes = true;
    a.client.stop();
    await expect(a.client.deleteAccountData()).rejects.toThrow(/remain/i);
    // Nothing was deleted, and the Auth user must not have been touched:
    // the caller aborts on this throw, so no docs are orphaned.
    expect(backend.docCount()).toBe(before);
  });

  it('a failed delete aborts with nothing deleted locally', async () => {
    const backend = new MapBackend();
    const a = await makeDevice(backend);
    await answer(a, 3);
    await a.client.sync();
    const before = backend.docCount();
    backend.failDeletesWith = new FirestoreTransportError('delete failed', { code: 'unavailable', retryable: true });
    a.client.stop();
    await expect(a.client.deleteAccountData()).rejects.toThrow(/delete failed/);
    expect(backend.docCount()).toBe(before);
  });
});

/* ------------------------------------------------------------------ */
/* Session-level deletion                                              */
/* ------------------------------------------------------------------ */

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

/** Controllable auth provider: one account, no network, no Firebase SDK. */
class FakeAuthProvider implements AuthProvider {
  configured = true;
  deletedUids: string[] = [];
  failDeleteWith: unknown = null;
  /** Providers on the signed-in user; password accounts must re-authenticate with 'secret1'. */
  providers: string[] = ['password'];
  reauthentications: (string | undefined)[] = [];
  /** When set, reauthenticate() rejects with this (e.g. a blocked popup). */
  reauthError: unknown = null;
  redirectReauthCalls = 0;
  /** When set, starting the redirect rejects with this. */
  redirectReauthError: unknown = null;
  /** ID-token auth_time the provider reports, ms since epoch. */
  authTimeMs: number | null = null;
  /** Outcome checkRedirect() reports for this load. */
  redirectOutcome: RedirectOutcome = NO_REDIRECT;
  private reauthenticated = false;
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
    const u = { uid: `uid-${email}`, email, providers: this.providers };
    this.current = u;
    this.emit();
    return u;
  }
  async signUpWithEmail(email: string) {
    const u = { uid: `uid-${email}`, email, providers: this.providers };
    this.current = u;
    this.emit();
    return u;
  }
  async signInWithGoogle() {
    throw new Error('Google sign-in is not available in tests');
  }
  async sendPasswordReset() {}
  async signOut() {
    this.current = null;
    this.emit();
  }
  async updatePassword() {}
  async verifyBeforeUpdateEmail() {}
  get currentUser() {
    return this.current;
  }
  /** Restores a persisted session, as a page reload after a redirect would. */
  restore(user: AuthUser | null, reauthenticated = false) {
    this.current = user;
    this.reauthenticated = reauthenticated;
    if (user?.providers) this.providers = user.providers;
  }
  async reauthenticate(password?: string) {
    this.reauthentications.push(password);
    if (this.reauthError) throw this.reauthError;
    if (this.providers.includes('password') && password !== 'secret1') {
      throw Object.assign(new Error('wrong password'), { code: 'auth/invalid-credential' });
    }
    this.reauthenticated = true;
  }
  async deleteUser() {
    if (this.failDeleteWith) throw this.failDeleteWith;
    // Firebase refuses to delete a user whose sign-in is not recent
    // (#249): without a re-authentication in this session, deletion
    // rejects exactly as the live service did minutes after sign-up.
    if (!this.reauthenticated) {
      throw Object.assign(new Error('requires recent login'), { code: 'auth/requires-recent-login' });
    }
    if (!this.current) throw new Error('No account is signed in');
    this.deletedUids.push(this.current.uid);
    this.current = null;
    this.emit();
  }
  async reauthenticateWithGoogleRedirect() {
    this.redirectReauthCalls++;
    if (this.redirectReauthError) throw this.redirectReauthError;
    // In the real app the page now navigates to Google; the return
    // is modelled by respawning the session (see makeSessionHarness).
  }
  async reauthenticateWithGoogle() {}
  async linkGoogleWithPopup(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async linkGoogleWithRedirect() {}
  async linkPassword(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async unlinkProvider(): Promise<AuthUser> { throw new Error('not used in this suite'); }
  async lastAuthProof() {
    return { authTimeMs: this.authTimeMs, signInProvider: null };
  }
  async lastAuthTime() {
    return this.authTimeMs;
  }
  async checkRedirect() {
    return this.redirectOutcome;
  }
}

interface SessionHarness {
  session: AccountSession;
  auth: FakeAuthProvider;
  meta: MemoryDeviceMeta;
  backend: MapBackend;
  stores: Map<string, Persistence>;
  deletedDbs: string[];
  pendingStore: PendingDeletionStore;
  /** Raw persisted intent JSON, as localStorage would hold it. */
  rawPending: () => string | null;
  clock: { now: number };
  preferRedirect: { value: boolean };
  /** When true, persisting the intent throws, as in private browsing. */
  failPendingSave: { value: boolean };
  /**
   * A fresh session over the same device state (persisted auth,
   * intent store, databases, backend), modelling the page reload
   * that follows a Google redirect.
   */
  respawn: (opts?: {
    user?: AuthUser | null;
    authTimeMs?: number | null;
    redirectOutcome?: RedirectOutcome;
    reauthenticated?: boolean;
  }) => { session: AccountSession; auth: FakeAuthProvider };
}

function makeSessionHarness(): SessionHarness {
  const auth = new FakeAuthProvider();
  const meta = new MemoryDeviceMeta();
  const backend = new MapBackend();
  const stores = new Map<string, Persistence>();
  const deletedDbs: string[] = [];
  const clock = { now: NOW };
  const preferRedirect = { value: false };
  const storageData = new Map<string, string>();
  const failPendingSave = { value: false };
  const pendingStore = localStoragePendingDeletionStore({
    getItem: (k) => storageData.get(k) ?? null,
    setItem: (k, v) => {
      if (failPendingSave.value) throw new Error('storage unavailable');
      storageData.set(k, v);
    },
    removeItem: (k) => void storageData.delete(k),
  });
  const createPersistence = (name: string) => {
    let p = stores.get(name);
    if (!p) {
      p = new MemoryPersistence();
      stores.set(name, p);
    }
    return p;
  };
  const createSyncClient = (col: Collection, user: AuthUser | null) =>
    user
      ? new FirestoreSyncClient(col, user.uid, { backend, now: () => NOW, random: () => 0.5 })
      : new LocalSyncClient();
  const deletePersistence = async (name: string) => {
    deletedDbs.push(name);
    stores.delete(name);
  };
  const makeSession = (provider: FakeAuthProvider) =>
    new AccountSession({
      authProvider: provider,
      deviceMetaStore: meta,
      createPersistence,
      createSyncClient,
      deletePersistence,
      pendingDeletionStore: pendingStore,
      now: () => clock.now,
      preferRedirectReauth: () => preferRedirect.value,
    });
  const session = makeSession(auth);
  const respawn: SessionHarness['respawn'] = (opts = {}) => {
    const nextAuth = new FakeAuthProvider();
    nextAuth.restore(opts.user !== undefined ? opts.user : auth.currentUser, opts.reauthenticated ?? false);
    nextAuth.authTimeMs = opts.authTimeMs ?? null;
    nextAuth.redirectOutcome = opts.redirectOutcome ?? NO_REDIRECT;
    return { session: makeSession(nextAuth), auth: nextAuth };
  };
  return {
    session,
    auth,
    meta,
    backend,
    stores,
    deletedDbs,
    pendingStore,
    rawPending: () => storageData.get(PENDING_DELETION_KEY) ?? null,
    clock,
    preferRedirect,
    failPendingSave,
    respawn,
  };
}

async function addDeckWithNote(col: Collection, deckName: string) {
  const deck = col.getOrCreateDeck(deckName);
  col.addNote(NT_BASIC, [`q-${deckName}`, `a-${deckName}`], [], deck.id);
  await col.flush();
  return deck;
}

describe('AccountSession.deleteAccount', () => {
  it('deletes the subtree, the Auth user, the local database, and the known account', async () => {
    const { session, auth, meta, backend, stores, deletedDbs } = makeSessionHarness();
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    const card = [...session.col.cards.values()][0];
    await session.col.answer(card.id, 3, 0);
    await session.syncClient.sync();
    expect(session.syncClient.status.state).toBe('idle');
    expect(backend.docCount()).toBeGreaterThan(0);
    const dbName = await accountDbName(user.uid);
    expect(stores.has(dbName)).toBe(true);

    const { deletedDocs } = await session.deleteAccount('secret1');
    expect(deletedDocs).toBeGreaterThan(0);
    expect(backend.docCount()).toBe(0);
    expect(auth.deletedUids).toEqual([user.uid]);
    expect(deletedDbs).toEqual([dbName]);
    expect(stores.has(dbName)).toBe(false);
    expect(await meta.getKnownAccounts()).toEqual([]);
    expect(session.status).toBe('signed-out');
    // The placeholder shows only the built-in Default deck, never A's decks.
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);

    // Re-registering the same email starts from an empty collection.
    await session.signUpWithEmail('a@example.com', 'secret1');
    expect(session.status).toBe('signed-in');
    expect(session.col.sortedDecks().map((d) => d.name)).toEqual(['Default']);
    expect(session.col.cards.size).toBe(0);
  });

  it('a stale session re-authenticates first: a wrong password deletes nothing, the right one completes both halves (#249)', async () => {
    const { session, auth, meta, backend, stores, deletedDbs } = makeSessionHarness();
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    await session.syncClient.sync();
    const before = backend.docCount();
    expect(before).toBeGreaterThan(0);

    // The live failure: minutes after sign-up, deletion wiped the
    // Firestore subtree and only then hit auth/requires-recent-login,
    // leaving the Auth user alive and the app signed in over wiped
    // data. Now re-authentication runs first, so a wrong password
    // aborts with every half untouched.
    await expect(session.deleteAccount('wrong-password')).rejects.toThrow(/wrong password/);
    expect(backend.docCount()).toBe(before);
    expect(session.status).toBe('signed-in');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
    expect(auth.deletedUids).toEqual([]);
    expect(deletedDbs).toEqual([]);
    expect(await meta.getKnownAccounts()).toHaveLength(1);
    const dbName = await accountDbName(user.uid);
    expect(stores.has(dbName)).toBe(true);
    // Sync was never stopped for the failed attempt.
    expect(session.syncClient.status.state).not.toBe('disabled');

    // No password at all is refused the same way, before any deletion.
    await expect(session.deleteAccount()).rejects.toThrow(/wrong password/);
    expect(backend.docCount()).toBe(before);
    expect(auth.deletedUids).toEqual([]);

    // The retry with the right password completes both halves in one
    // flow: subtree, Auth user, local database, known account.
    const { deletedDocs } = await session.deleteAccount('secret1');
    expect(deletedDocs).toBe(before);
    expect(backend.docCount()).toBe(0);
    expect(auth.deletedUids).toEqual([user.uid]);
    expect(deletedDbs).toEqual([dbName]);
    expect(session.status).toBe('signed-out');
    expect(auth.reauthentications).toEqual(['wrong-password', undefined, 'secret1']);
  });

  it('a Google account re-authenticates without a password before anything is deleted (#249)', async () => {
    const { session, auth, backend } = makeSessionHarness();
    auth.providers = ['google.com'];
    await session.init();
    const user = await session.signUpWithEmail('g@example.com', 'secret1');
    await addDeckWithNote(session.col, 'G-deck');
    await session.syncClient.sync();
    expect(backend.docCount()).toBeGreaterThan(0);

    await session.deleteAccount();
    expect(auth.reauthentications).toEqual([undefined]);
    expect(backend.docCount()).toBe(0);
    expect(auth.deletedUids).toEqual([user.uid]);
    expect(session.status).toBe('signed-out');
  });

  it('a deleteUser failure after re-authentication still aborts with local data intact and retries cleanly', async () => {
    const { session, auth, meta, backend, stores, deletedDbs } = makeSessionHarness();
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    await session.syncClient.sync();
    expect(backend.docCount()).toBeGreaterThan(0);

    auth.failDeleteWith = new Error('auth service unavailable');
    await expect(session.deleteAccount('secret1')).rejects.toThrow(/auth service unavailable/);
    expect(session.status).toBe('signed-in');
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
    expect(auth.deletedUids).toEqual([]);
    expect(deletedDbs).toEqual([]);
    expect(await meta.getKnownAccounts()).toHaveLength(1);
    const dbName = await accountDbName(user.uid);
    expect(stores.has(dbName)).toBe(true);
    auth.failDeleteWith = null;
    await session.deleteAccount('secret1');
    expect(session.status).toBe('signed-out');
    expect(auth.deletedUids).toEqual([user.uid]);
  });

  it('a subtree failure aborts before the Auth user is deleted', async () => {
    const { session, auth, backend, stores } = makeSessionHarness();
    await session.init();
    const user = await session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(session.col, 'A-deck');
    await session.syncClient.sync();
    const before = backend.docCount();
    expect(before).toBeGreaterThan(0);
    backend.failDeletesWith = new Error('subtree delete failed');

    await expect(session.deleteAccount('secret1')).rejects.toThrow(/subtree delete failed/);
    expect(session.status).toBe('signed-in');
    expect(auth.deletedUids).toEqual([]);
    expect(backend.docCount()).toBe(before);
    expect(session.col.sortedDecks().map((d) => d.name)).toContain('A-deck');
    const dbName = await accountDbName(user.uid);
    expect(stores.has(dbName)).toBe(true);
  });

  it('throws when no account is signed in', async () => {
    const { session } = makeSessionHarness();
    await session.init();
    expect(session.status).toBe('signed-out');
    await expect(session.deleteAccount()).rejects.toThrow(/No account is signed in/);
  });

  it('throws in local-only mode', async () => {
    const { session } = makeSessionHarness();
    await session.init();
    await session.continueLocally();
    expect(session.status).toBe('local');
    await expect(session.deleteAccount()).rejects.toThrow(/No account is signed in/);
  });
});

/* ------------------------------------------------------------------ */
/* Pending-deletion intent lifecycle (#252)                            */
/* ------------------------------------------------------------------ */

describe('pending-deletion intent store', () => {
  function mapStore() {
    const data = new Map<string, string>();
    const store = localStoragePendingDeletionStore({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    });
    return { data, store };
  }

  it('round-trips an intent holding only uid and timestamps, no credentials', () => {
    const { data, store } = mapStore();
    const intent = createPendingDeletionIntent('uid-1', NOW);
    store.save(intent);
    const raw = data.get(PENDING_DELETION_KEY)!;
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['createdAt', 'expiresAt', 'uid', 'v']);
    expect(raw).not.toMatch(/password|token|credential|email/i);
    expect(store.load()).toEqual(intent);
    expect(intent.expiresAt - intent.createdAt).toBe(PENDING_DELETION_TTL_MS);
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('drops malformed or wrong-shaped stored intents instead of honouring them', () => {
    const { data, store } = mapStore();
    for (const raw of [
      '{not json',
      JSON.stringify({ v: 2, uid: 'uid-1', createdAt: NOW, expiresAt: NOW + 1000 }),
      JSON.stringify({ v: 1, uid: '', createdAt: NOW, expiresAt: NOW + 1000 }),
      JSON.stringify({ v: 1, uid: 'uid-1', createdAt: NOW, expiresAt: NOW }),
      JSON.stringify({ v: 1, uid: 'uid-1', createdAt: 'now', expiresAt: NOW + 1000 }),
    ]) {
      data.set(PENDING_DELETION_KEY, raw);
      expect(store.load()).toBeNull();
      expect(data.has(PENDING_DELETION_KEY)).toBe(false);
    }
  });

  it('auth recency requires authentication after the intent and inside the window', () => {
    const intent = createPendingDeletionIntent('uid-1', NOW);
    expect(isAuthRecentForIntent(intent, NOW + MIN, NOW + 2 * MIN)).toBe(true);
    // Authenticated before the intent existed: the old session, not a
    // re-authentication for this deletion.
    expect(isAuthRecentForIntent(intent, NOW - 10 * MIN, NOW + MIN)).toBe(false);
    // Authenticated for the intent, but deletion would start too late.
    expect(isAuthRecentForIntent(intent, NOW + MIN, NOW + MIN + RECENT_AUTH_WINDOW_MS + 1)).toBe(false);
    expect(isAuthRecentForIntent(intent, null, NOW)).toBe(false);
  });

  it('evaluatePendingDeletion covers resume, expiry, wrong account, cancel, and stale auth', () => {
    const intent = createPendingDeletionIntent('uid-1', NOW);
    const base = { intent, uid: 'uid-1', authTimeMs: NOW + MIN, now: NOW + 2 * MIN };
    expect(evaluatePendingDeletion({ ...base, intent: null }).kind).toBe('none');
    expect(evaluatePendingDeletion(base).kind).toBe('resume');
    expect(
      evaluatePendingDeletion({ ...base, authTimeMs: null, redirectReauthenticated: true }).kind,
    ).toBe('resume');
    // Firebase reporting the redirect re-authentication is proof on
    // its own; a device clock ahead of the auth time must not veto it
    // while the authentication is still recent.
    expect(
      evaluatePendingDeletion({ ...base, authTimeMs: NOW - 2 * MIN, redirectReauthenticated: true }).kind,
    ).toBe('resume');
    expect(evaluatePendingDeletion({ ...base, now: intent.expiresAt + 1 }).kind).toBe('expired');
    expect(evaluatePendingDeletion({ ...base, uid: 'uid-2' }).kind).toBe('wrong-account');
    expect(evaluatePendingDeletion({ ...base, uid: null }).kind).toBe('wrong-account');
    expect(evaluatePendingDeletion({ ...base, redirectError: 'nope' }).kind).toBe('redirect-error');
    // Back with only the pre-intent authentication: cancelled at Google.
    expect(evaluatePendingDeletion({ ...base, authTimeMs: NOW - 30 * MIN }).kind).toBe('not-confirmed');
    expect(evaluatePendingDeletion({ ...base, authTimeMs: null }).kind).toBe('not-confirmed');
    // Re-authenticated, but the app was reopened after the window.
    expect(
      evaluatePendingDeletion({ ...base, now: NOW + MIN + RECENT_AUTH_WINDOW_MS + 1 }).kind,
    ).toBe('stale-auth');
  });

  it('standalone iOS detection requires both installed and iOS', () => {
    const base = { standaloneDisplay: false, userAgent: '', hasPrompt: false };
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
    expect(isStandaloneIosEnv({ ...base, standaloneDisplay: true, userAgent: iphone })).toBe(true);
    expect(isStandaloneIosEnv({ ...base, navigatorStandalone: true, userAgent: iphone })).toBe(true);
    expect(isStandaloneIosEnv({ ...base, userAgent: iphone })).toBe(false);
    expect(
      isStandaloneIosEnv({ ...base, standaloneDisplay: true, userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }),
    ).toBe(false);
    // iPadOS reporting a desktop Mac agent, installed.
    expect(
      isStandaloneIosEnv({
        ...base,
        standaloneDisplay: true,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Redirect re-authentication for Google deletion (#252)               */
/* ------------------------------------------------------------------ */

async function setupGoogleAccount(h: SessionHarness) {
  h.auth.providers = ['google.com'];
  await h.session.init();
  const user = await h.session.signUpWithEmail('g@example.com', 'secret1');
  await addDeckWithNote(h.session.col, 'G-deck');
  await h.session.syncClient.sync();
  const before = h.backend.docCount();
  expect(before).toBeGreaterThan(0);
  return { user, before };
}

/** Starts a redirect deletion and returns the persisted intent. */
async function startRedirect(h: SessionHarness) {
  const result = await h.session.deleteAccount();
  expect(result).toEqual({ deletedDocs: 0, redirecting: true });
  const intent = h.pendingStore.load();
  expect(intent).not.toBeNull();
  return intent!;
}

/** Models the return load after a successful Google re-authentication. */
async function returnFromGoogle(h: SessionHarness, user: AuthUser) {
  h.clock.now += MIN;
  const next = h.respawn({
    authTimeMs: h.clock.now,
    redirectOutcome: {
      error: null,
      errorCode: null,
      operationType: 'reauthenticate',
      uid: user.uid,
    },
    reauthenticated: true,
  });
  await next.session.init();
  return next;
}

describe('AccountSession redirect deletion (#252)', () => {
  it('installed iOS Google account goes straight to redirect, deleting nothing first', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;

    const intent = await startRedirect(h);
    expect(intent.uid).toBe(user.uid);
    expect(h.auth.redirectReauthCalls).toBe(1);
    // No popup was attempted, and nothing was deleted before the
    // re-authentication succeeds (#249 invariant).
    expect(h.auth.reauthentications).toEqual([]);
    expect(h.backend.docCount()).toBe(before);
    expect(h.auth.deletedUids).toEqual([]);
    expect(h.deletedDbs).toEqual([]);
    expect(h.session.status).toBe('signed-in');
    expect(h.rawPending()).not.toMatch(/password|token|credential/i);
  });

  it('a blocked or unavailable popup falls back to redirect with nothing deleted', async () => {
    for (const code of ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment']) {
      const h = makeSessionHarness();
      const { before } = await setupGoogleAccount(h);
      h.auth.reauthError = Object.assign(new Error(code), { code });

      const intent = await startRedirect(h);
      expect(intent.uid).toBeTruthy();
      expect(h.auth.reauthentications).toEqual([undefined]);
      expect(h.auth.redirectReauthCalls).toBe(1);
      expect(h.backend.docCount()).toBe(before);
      expect(h.auth.deletedUids).toEqual([]);
    }
  });

  it('popup fallback applies even when the snapshot provider list is unknown', async () => {
    const h = makeSessionHarness();
    h.auth.providers = [];
    await h.session.init();
    await h.session.signUpWithEmail('g@example.com', 'secret1');
    await addDeckWithNote(h.session.col, 'G-deck');
    await h.session.syncClient.sync();
    const before = h.backend.docCount();
    h.auth.reauthError = Object.assign(new Error('blocked'), { code: 'auth/popup-blocked' });

    await startRedirect(h);
    expect(h.auth.redirectReauthCalls).toBe(1);
    expect(h.backend.docCount()).toBe(before);
  });

  it('a dismissed popup is a cancellation: no redirect, no intent, nothing deleted', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.auth.reauthError = Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' });

    await expect(h.session.deleteAccount()).rejects.toThrow(/closed/);
    expect(h.auth.redirectReauthCalls).toBe(0);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(h.auth.deletedUids).toEqual([]);
    expect(h.session.status).toBe('signed-in');
  });

  it('a redirect that cannot start clears the intent and deletes nothing', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    h.auth.redirectReauthError = new Error('redirect unavailable');

    await expect(h.session.deleteAccount()).rejects.toThrow(/redirect unavailable/);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(h.auth.deletedUids).toEqual([]);
  });

  it('an intent that cannot be persisted fails before leaving for Google', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    h.failPendingSave.value = true;

    await expect(h.session.deleteAccount()).rejects.toThrow(/Nothing was deleted/);
    expect(h.auth.redirectReauthCalls).toBe(0);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
  });

  it('password accounts never redirect, even in the installed app', async () => {
    const h = makeSessionHarness();
    await h.session.init();
    await h.session.signUpWithEmail('a@example.com', 'secret1');
    await addDeckWithNote(h.session.col, 'A-deck');
    await h.session.syncClient.sync();
    h.preferRedirect.value = true;

    await h.session.deleteAccount('secret1');
    expect(h.auth.redirectReauthCalls).toBe(0);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.session.status).toBe('signed-out');
  });

  it('on return it asks before deleting, then confirmation completes both halves', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    const next = await returnFromGoogle(h, user);
    // Never auto-delete silently on load: the prompt is armed and
    // every half is still intact.
    expect(next.session.snapshot.pendingDeletion).toEqual({ uid: user.uid, email: 'g@example.com' });
    expect(next.session.snapshot.deletionNotice).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
    expect(h.deletedDbs).toEqual([]);
    expect(next.session.status).toBe('signed-in');

    const { deletedDocs } = await next.session.resumePendingDeletion();
    expect(deletedDocs).toBe(before);
    expect(h.backend.docCount()).toBe(0);
    expect(next.auth.deletedUids).toEqual([user.uid]);
    expect(h.deletedDbs).toEqual([await accountDbName(user.uid)]);
    expect(await h.meta.getKnownAccounts()).toEqual([]);
    expect(h.pendingStore.load()).toBeNull();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.status).toBe('signed-out');
  });

  it('resume tolerates a device clock ahead of the Firebase auth time', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    // Auth time reads two minutes before the intent was created
    // (device clock ahead), but Firebase reported the redirect
    // re-authentication and it is still inside the window.
    h.clock.now += MIN;
    const next = h.respawn({
      authTimeMs: NOW - 2 * MIN,
      redirectOutcome: {
        error: null,
        errorCode: null,
        operationType: 'reauthenticate',
        uid: user.uid,
      },
      reauthenticated: true,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).not.toBeNull();
    const { deletedDocs } = await next.session.resumePendingDeletion();
    expect(deletedDocs).toBe(before);
    expect(next.auth.deletedUids).toEqual([user.uid]);
  });

  it('cancelling at the in-app confirmation deletes nothing and clears the intent', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);
    const next = await returnFromGoogle(h, user);
    expect(next.session.snapshot.pendingDeletion).not.toBeNull();

    next.session.cancelPendingDeletion();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
    expect(next.session.status).toBe('signed-in');
    await expect(next.session.resumePendingDeletion()).rejects.toThrow(/waiting for confirmation/);
  });

  it('a different account on return clears the intent and deletes nothing', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    h.clock.now += MIN;
    const next = h.respawn({
      user: { uid: 'uid-other@example.com', email: 'other@example.com', providers: ['google.com'] },
      authTimeMs: h.clock.now,
      reauthenticated: true,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toMatch(/different account/i);
    expect(next.session.snapshot.deletionNotice).toMatch(/nothing was deleted/i);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
    next.session.clearDeletionNotice();
    expect(next.session.snapshot.deletionNotice).toBeNull();
  });

  it('a wrong-account redirect error is explained and deletes nothing', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    h.clock.now += MIN;
    const next = h.respawn({
      authTimeMs: NOW - 30 * MIN,
      redirectOutcome: {
        error: friendlyAuthError({ code: 'auth/user-mismatch' }),
        errorCode: 'auth/user-mismatch',
        operationType: null,
        uid: null,
      },
    });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toMatch(/different account/i);
    expect(next.session.snapshot.deletionNotice).toMatch(/nothing was deleted/i);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
    expect(next.session.status).toBe('signed-in');
  });

  it('cancelling at Google returns without fresh auth: no prompt, nothing deleted', async () => {
    const h = makeSessionHarness();
    const { before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    h.clock.now += MIN;
    const next = h.respawn({ authTimeMs: NOW - 30 * MIN });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toMatch(/not completed/i);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
  });

  it('an expired intent never resumes, even with a fresh authentication', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    h.clock.now += PENDING_DELETION_TTL_MS + MIN;
    const next = h.respawn({
      authTimeMs: h.clock.now,
      redirectOutcome: {
        error: null,
        errorCode: null,
        operationType: 'reauthenticate',
        uid: user.uid,
      },
      reauthenticated: true,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toMatch(/expired/i);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
  });

  it('returning after the recent-auth window asks for a fresh start', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    // Re-authenticated promptly, but the app was only reopened later.
    h.clock.now += RECENT_AUTH_WINDOW_MS + 2 * MIN;
    const next = h.respawn({
      authTimeMs: NOW + MIN,
      redirectOutcome: {
        error: null,
        errorCode: null,
        operationType: 'reauthenticate',
        uid: user.uid,
      },
      reauthenticated: true,
    });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toMatch(/no longer recent enough/i);
    expect(h.pendingStore.load()).toBeNull();
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
  });

  it('waiting too long at the confirmation prompt aborts before deleting anything', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);
    const next = await returnFromGoogle(h, user);
    expect(next.session.snapshot.pendingDeletion).not.toBeNull();

    h.clock.now += RECENT_AUTH_WINDOW_MS + MIN;
    await expect(next.session.resumePendingDeletion()).rejects.toThrow(/no longer recent enough/i);
    expect(h.backend.docCount()).toBe(before);
    expect(next.auth.deletedUids).toEqual([]);
    expect(h.deletedDbs).toEqual([]);
    expect(h.pendingStore.load()).toBeNull();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.status).toBe('signed-in');
  });

  it('signing out abandons a pending deletion', async () => {
    const h = makeSessionHarness();
    const { user, before } = await setupGoogleAccount(h);
    h.preferRedirect.value = true;
    await startRedirect(h);

    await h.session.signOut();
    expect(h.pendingStore.load()).toBeNull();

    // Even signing back in as the same account with a fresh auth
    // time does not resurrect the prompt.
    h.clock.now += MIN;
    const next = h.respawn({ user, authTimeMs: h.clock.now, reauthenticated: true });
    await next.session.init();
    expect(next.session.snapshot.pendingDeletion).toBeNull();
    expect(next.session.snapshot.deletionNotice).toBeNull();
    expect(h.backend.docCount()).toBe(before);
  });
});

describe('friendlyAuthError', () => {
  it('maps requires-recent-login to a re-sign-in prompt', () => {
    expect(friendlyAuthError({ code: 'auth/requires-recent-login' })).toMatch(/sign in again/i);
  });

  it('maps popup-blocked to a nothing-changed message (#252 fallback handles the rest)', () => {
    const message = friendlyAuthError({ code: 'auth/popup-blocked' });
    expect(message).toMatch(/blocked/i);
    // Neutral since #280: the same code reaches sign-in-method flows,
    // where "nothing was deleted" would be the wrong reassurance. The
    // deletion notices add their own nothing-deleted wording.
    expect(message).toMatch(/nothing was changed/i);
    expect(message).not.toMatch(/sign out/i);
  });

  it('maps user-mismatch to a different-account, nothing-changed message', () => {
    const message = friendlyAuthError({ code: 'auth/user-mismatch' });
    expect(message).toMatch(/different account/i);
    expect(message).toMatch(/nothing was changed/i);
  });
});

describe('deleteIndexedDatabase naming', () => {
  it('never touches the legacy local-only database', async () => {
    // The deletion path derives the name from the signed-in uid; the
    // legacy database name is a different constant and is never passed.
    expect(LEGACY_DB_NAME).toBe('anki-web');
    expect(await accountDbName('uid-a@example.com')).not.toBe(LEGACY_DB_NAME);
  });

  it('removes an account from the known list', async () => {
    const meta = new MemoryDeviceMeta();
    await meta.recordAccount('uid-1', 'one@example.com');
    await meta.recordAccount('uid-2', 'two@example.com');
    await meta.removeAccount('uid-1');
    expect((await meta.getKnownAccounts()).map((a) => a.uid)).toEqual(['uid-2']);
    await meta.removeAccount('uid-missing');
    expect((await meta.getKnownAccounts()).map((a) => a.uid)).toEqual(['uid-2']);
  });
});
