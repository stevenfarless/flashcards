/**
 * Account deletion tests (issue #35).
 *
 * FirestoreSyncClient.deleteAccountData() against a small in-memory
 * backend, and AccountSession.deleteAccount() end to end with a fake
 * auth provider: subtree deletion, Auth user deletion, local database
 * deletion, and known-account removal — plus the abort paths, where a
 * failure must leave the account signed in with its local data intact.
 *
 * Live Firestore deletion is not tested here: no Firebase project
 * exists for this app yet (docs/firebase-sync.md). The fake backend
 * proves the staging and the counts; the real backend path is verified
 * after project creation.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { accountDbName, LEGACY_DB_NAME } from '../src/core/accounts';
import { friendlyAuthError, type AuthProvider, type AuthUser } from '../src/core/auth';
import type { DeviceMetaLike, KnownAccount } from '../src/core/deviceMeta';
import { Collection } from '../src/core/collection';
import { MemoryPersistence, type Persistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { CardState, type Card } from '../src/core/types';
import { FirestoreTransportError, type FirestoreBackend, type FirestoreDocSnapshot, type PageQuery } from '../src/sync/firestoreBackend';
import { FirestoreSyncClient } from '../src/sync/firestoreTransport';
import { SyncClient, httpTransport } from '../src/sync/client';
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
}

/** Controllable auth provider: one account, no network, no Firebase SDK. */
class FakeAuthProvider implements AuthProvider {
  configured = true;
  deletedUids: string[] = [];
  failDeleteWith: unknown = null;
  /** Providers on the signed-in user; password accounts must re-authenticate with 'secret1'. */
  providers: string[] = ['password'];
  reauthentications: (string | undefined)[] = [];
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
  async signOut() {
    this.current = null;
    this.emit();
  }
  async reauthenticate(password?: string) {
    this.reauthentications.push(password);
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
  async checkRedirectError() {
    return null;
  }
}

interface SessionHarness {
  session: AccountSession;
  auth: FakeAuthProvider;
  meta: MemoryDeviceMeta;
  backend: MapBackend;
  stores: Map<string, Persistence>;
  deletedDbs: string[];
}

function makeSessionHarness(): SessionHarness {
  const auth = new FakeAuthProvider();
  const meta = new MemoryDeviceMeta();
  const backend = new MapBackend();
  const stores = new Map<string, Persistence>();
  const deletedDbs: string[] = [];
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
    createSyncClient: (col, user) =>
      user
        ? new FirestoreSyncClient(col, user.uid, { backend, now: () => NOW, random: () => 0.5 })
        : new SyncClient(col, httpTransport),
    deletePersistence: async (name) => {
      deletedDbs.push(name);
      stores.delete(name);
    },
  });
  return { session, auth, meta, backend, stores, deletedDbs };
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

describe('friendlyAuthError', () => {
  it('maps requires-recent-login to a re-sign-in prompt', () => {
    expect(friendlyAuthError({ code: 'auth/requires-recent-login' })).toMatch(/sign in again/i);
  });

  it('maps popup-blocked to browser-tab guidance, not a sign-out retry loop', () => {
    const message = friendlyAuthError({ code: 'auth/popup-blocked' });
    expect(message).toMatch(/nothing was deleted/i);
    expect(message).toMatch(/browser tab or on desktop/i);
    expect(message).toContain('#252');
    expect(message).not.toMatch(/sign out/i);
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
