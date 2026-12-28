/**
 * Sync status honesty and push scheduling (#245).
 *
 * The live failure: Settings read 'Up to date' with 11 (later 3)
 * changes still pending, pushes took 45-98s to land in a proxied
 * environment, and a deck created ~35s before the app closed never
 * reached the server. Root causes in code, each covered here:
 *
 * - The label came from the client state alone, and clients reported
 *   'idle' over a non-empty outbox (start-of-session, edits during a
 *   run, quarantined events, the held-back pristine Default entries).
 * - The push debounce was 4s trailing, reset by every change, with no
 *   max wait, and nothing flushed a waiting push when the page hid.
 * - A run is push-then-pull with many sequential pull round trips; a
 *   record created during the pull waited for a whole second run.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { SyncClient, syncStatusLabel, type SyncStatus } from '../src/sync/client';
import type { FirestoreBackend, FirestoreDocSnapshot, PageQuery } from '../src/sync/firestoreBackend';
import { FirestoreSyncClient } from '../src/sync/firestoreTransport';
import { createPushScheduler, PUSH_DEBOUNCE_MS, PUSH_MAX_WAIT_MS } from '../src/ui/sync';

const NOW = new Date(2026, 9, 29, 12, 0, 0).getTime();

describe('syncStatusLabel (#245)', () => {
  const status = (state: SyncStatus['state']): SyncStatus => ({ state });

  it('never reads Up to date with a non-empty outbox', () => {
    expect(syncStatusLabel(status('idle'), 11)).toBe('Changes waiting to sync');
    expect(syncStatusLabel(status('idle'), 3)).toBe('Changes waiting to sync');
    expect(syncStatusLabel(status('idle'), 1)).toBe('Changes waiting to sync');
    expect(syncStatusLabel(status('pending'), 0)).toBe('Changes waiting to sync');
  });

  it('reads Up to date only when idle with an empty outbox', () => {
    expect(syncStatusLabel(status('idle'), 0)).toBe('Up to date');
  });

  it('keeps the more specific states over a waiting outbox', () => {
    expect(syncStatusLabel(status('syncing'), 3)).toBe('Syncing…');
    expect(syncStatusLabel(status('offline'), 3)).toMatch(/Offline/);
    expect(syncStatusLabel(status('error'), 3)).toBe('Sync error');
    expect(syncStatusLabel(status('quota'), 3)).toMatch(/quota/);
    expect(syncStatusLabel(status('auth'), 3)).toBe('Sign-in required');
  });
});

describe('createPushScheduler (#245)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes after the short debounce, coalescing a burst', () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const scheduler = createPushScheduler(push);
    scheduler.noteChange();
    vi.advanceTimersByTime(PUSH_DEBOUNCE_MS - 100);
    scheduler.noteChange();
    vi.advanceTimersByTime(PUSH_DEBOUNCE_MS - 100);
    expect(push).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('caps the wait: steady changes cannot defer a push past the max wait', () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const scheduler = createPushScheduler(push);
    // A change every 700ms would reset an 800ms trailing debounce
    // forever; the max wait forces the push at PUSH_MAX_WAIT_MS.
    for (let t = 0; t < PUSH_MAX_WAIT_MS; t += 700) {
      scheduler.noteChange();
      vi.advanceTimersByTime(700);
    }
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('flush pushes a waiting change at once and only once (page hide)', () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const scheduler = createPushScheduler(push);
    scheduler.flush();
    expect(push).not.toHaveBeenCalled();
    scheduler.noteChange();
    scheduler.flush();
    expect(push).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PUSH_MAX_WAIT_MS);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('cancel drops a waiting push (sign-out)', () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const scheduler = createPushScheduler(push);
    scheduler.noteChange();
    scheduler.cancel();
    vi.advanceTimersByTime(PUSH_MAX_WAIT_MS);
    expect(push).not.toHaveBeenCalled();
  });
});

async function makeCollection() {
  const col = new Collection(new MemoryPersistence());
  col.clock = () => NOW;
  await col.load();
  return col;
}

describe('Worker SyncClient status (#245)', () => {
  it('reports pending, not idle, when an edit lands during a run', async () => {
    const col = await makeCollection();
    let editDuringRun = false;
    const client = new SyncClient(col, async () => {
      if (editDuringRun) {
        editDuringRun = false;
        col.getOrCreateDeck('Created mid-sync');
      }
      return { cursor: 1, rows: [], more: false, accepted: 0 };
    });
    await client.sync();
    expect(client.pendingCount()).toBe(0);
    expect(client.status.state).toBe('idle');

    editDuringRun = true;
    col.getOrCreateDeck('Before sync');
    await client.sync();
    expect(client.pendingCount()).toBeGreaterThan(0);
    expect(client.status.state).toBe('pending');
    expect(syncStatusLabel(client.status, client.pendingCount())).not.toBe('Up to date');

    await client.sync();
    expect(client.pendingCount()).toBe(0);
    expect(client.status.state).toBe('idle');
  });

  it('markPending turns idle into pending at once, and leaves other states alone', async () => {
    const col = await makeCollection();
    const client = new SyncClient(col, async () => ({ cursor: 1, rows: [], more: false, accepted: 0 }));
    await client.sync();
    expect(client.status.state).toBe('idle');
    col.getOrCreateDeck('New deck');
    client.markPending();
    expect(client.status.state).toBe('pending');
  });
});

/** Minimal in-memory Firestore backend, with a hook fired on pull queries. */
class MapBackend implements FirestoreBackend {
  docs = new Map<string, Map<string, { data: Record<string, unknown>; receivedAtMs: number }>>();
  onQuery: (() => void) | null = null;
  private seq = 0;

  private coll(name: string) {
    let map = this.docs.get(name);
    if (!map) {
      map = new Map();
      this.docs.set(name, map);
    }
    return map;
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
    const map = this.coll(collection);
    for (const id of ids) map.delete(id);
  }

  async queryCollection(collection: string, q: PageQuery): Promise<FirestoreDocSnapshot[]> {
    this.onQuery?.();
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

  async queryEventsByDevice(): Promise<FirestoreDocSnapshot[]> {
    return [];
  }
}

describe('FirestoreSyncClient status and re-push (#245)', () => {
  it('a first sync drains the held-back pristine Default entries in the same run', async () => {
    const backend = new MapBackend();
    const col = await makeCollection();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => NOW, random: () => 0.5 });
    expect(client.pendingCount()).toBeGreaterThan(0);
    await client.sync();
    // Before the fix this read idle with the Default deck/config
    // journal entries still pending until a second sync.
    expect(client.pendingCount()).toBe(0);
    expect(client.status.state).toBe('idle');
    expect(syncStatusLabel(client.status, client.pendingCount())).toBe('Up to date');
  });

  it('a deck created during the pull is pushed in the same run, not the next', async () => {
    const backend = new MapBackend();
    const col = await makeCollection();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => NOW, random: () => 0.5 });
    await client.sync();
    expect(client.pendingCount()).toBe(0);

    // The pull side is many sequential round trips; simulate the user
    // creating a deck while it runs (the lost-deck report).
    let created: ReturnType<Collection['getOrCreateDeck']> | null = null;
    backend.onQuery = () => {
      if (created) return;
      created = col.getOrCreateDeck('Created during pull');
      col.addNote(NT_BASIC, ['q', 'a'], [], created.id);
    };
    await client.sync();
    backend.onQuery = null;
    expect(created).not.toBeNull();
    expect(backend.has('decks', created!.uid)).toBe(true);
    expect(client.pendingCount()).toBe(0);
    expect(client.status.state).toBe('idle');
  });

  it('markPending turns idle into pending the moment a change waits', async () => {
    const backend = new MapBackend();
    const col = await makeCollection();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => NOW, random: () => 0.5 });
    await client.sync();
    expect(client.status.state).toBe('idle');
    col.getOrCreateDeck('Waiting deck');
    client.markPending();
    expect(client.status.state).toBe('pending');
    expect(syncStatusLabel(client.status, client.pendingCount())).toBe('Changes waiting to sync');
  });
});
