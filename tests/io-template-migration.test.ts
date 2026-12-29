import { describe, expect, it } from 'vitest';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_IMAGE_OCCLUSION, templateFingerprint } from '../src/core/notetypes';
import type { Notetype } from '../src/core/types';
import type { FirestoreBackend, FirestoreDocSnapshot, PageQuery } from '../src/sync/firestoreBackend';
import { FirestoreSyncClient } from '../src/sync/firestoreTransport';

// Stored-template migration: a built-in Image Occlusion type still
// carrying the previous built-in template untouched moves to the
// current template on load and after a sync pull, without journaling
// or bumping rev, so it can never overwrite another device's
// customised template. The previous template's text is not kept in
// source (only its fingerprint), so these tests stand in a fake
// previous template and point the collection's fingerprint at it.

const PREV_QFMT = 'previous question {{Image}}';
const PREV_AFMT = 'previous answer {{Image}}';
const PREV_CSS = '.card { color: black; }';
const PREV_FINGERPRINT = templateFingerprint(PREV_QFMT, PREV_AFMT, PREV_CSS);
const CUSTOM_QFMT = 'my own question {{Image}} <!-- customised -->';

async function seedStoredIo(
  template: { name: string; qfmt: string; afmt: string; css: string; rev: number },
  journal: [string, number][] | null,
): Promise<MemoryPersistence> {
  const persistence = new MemoryPersistence();
  const seed = new Collection(persistence);
  await seed.load();
  await seed.flush();
  const row = persistence.data.get('notetypes')!.get(NT_IMAGE_OCCLUSION) as Notetype;
  row.templates = [{ name: template.name, qfmt: template.qfmt, afmt: template.afmt }];
  row.css = template.css;
  row.rev = template.rev;
  const meta = persistence.data.get('meta')!;
  if (journal === null) meta.delete('syncJournal');
  else meta.set('syncJournal', { key: 'syncJournal', value: journal });
  return persistence;
}

async function loadWithFingerprint(persistence: MemoryPersistence): Promise<Collection> {
  const col = new Collection(persistence);
  col.previousIoTemplateFingerprint = PREV_FINGERPRINT;
  await col.load();
  return col;
}

describe('stored Image Occlusion template migration', () => {
  it('migrates an untouched previous template, keeping the template name, rev, and journal', async () => {
    const persistence = await seedStoredIo(
      { name: 'Renamed card', qfmt: PREV_QFMT, afmt: PREV_AFMT, css: PREV_CSS, rev: 3 },
      [[`notetypes:${NT_IMAGE_OCCLUSION}`, 1]],
    );
    const col = await loadWithFingerprint(persistence);
    const nt = col.notetypes.get(NT_IMAGE_OCCLUSION)!;
    expect(nt.templates[0].name).toBe('Renamed card');
    expect(nt.templates[0].qfmt).toContain('could not be drawn');
    expect(nt.css).toContain('#f9d976');
    // Local-only: rev is not bumped and the pristine journal entry is
    // left exactly as it was, so nothing new is queued to push.
    expect(nt.rev).toBe(3);
    expect(col.syncJournal.get(`notetypes:${NT_IMAGE_OCCLUSION}`)).toBe(1);
  });

  it('creates no journal entry when the stored type had none', async () => {
    const persistence = await seedStoredIo(
      { name: 'Image Occlusion', qfmt: PREV_QFMT, afmt: PREV_AFMT, css: PREV_CSS, rev: 1 },
      null,
    );
    const col = await loadWithFingerprint(persistence);
    expect(col.notetypes.get(NT_IMAGE_OCCLUSION)!.templates[0].qfmt).toContain('could not be drawn');
    expect(col.syncJournal.has(`notetypes:${NT_IMAGE_OCCLUSION}`)).toBe(false);
  });

  it('leaves a customised template untouched', async () => {
    const persistence = await seedStoredIo(
      { name: 'Image Occlusion', qfmt: CUSTOM_QFMT, afmt: PREV_AFMT, css: PREV_CSS, rev: 4 },
      [[`notetypes:${NT_IMAGE_OCCLUSION}`, 1]],
    );
    const col = await loadWithFingerprint(persistence);
    const nt = col.notetypes.get(NT_IMAGE_OCCLUSION)!;
    expect(nt.templates[0].qfmt).toBe(CUSTOM_QFMT);
    expect(nt.css).toBe(PREV_CSS);
    expect(nt.rev).toBe(4);
  });
});

// Minimal in-memory Firestore backend: record docs by collection/id,
// received-at stamps in write order, pull pages honouring the cursor.
class FakeBackend implements FirestoreBackend {
  docs = new Map<string, Map<string, { data: Record<string, unknown>; receivedAtMs: number }>>();
  private seq = 0;

  seed(collection: string, id: string, data: Record<string, unknown>) {
    this.coll(collection).set(id, { data: structuredClone(data), receivedAtMs: 1000 + this.seq++ });
  }

  doc(collection: string, id: string): Record<string, unknown> | undefined {
    return this.coll(collection).get(id)?.data;
  }

  private coll(name: string) {
    let map = this.docs.get(name);
    if (!map) {
      map = new Map();
      this.docs.set(name, map);
    }
    return map;
  }

  async writeEvents(): Promise<void> {}
  async getEventDocs(ids: string[]): Promise<Map<string, FirestoreDocSnapshot | null>> {
    return new Map(ids.map((id) => [id, null]));
  }
  async getDoc(collection: string, id: string): Promise<FirestoreDocSnapshot | null> {
    const doc = this.coll(collection).get(id);
    return doc ? { id, data: doc.data, receivedAtMs: doc.receivedAtMs } : null;
  }
  async writeRecords(
    collection: string,
    docs: { id: string; data: Record<string, unknown> }[],
  ): Promise<void> {
    for (const d of docs) {
      this.coll(collection).set(d.id, { data: structuredClone(d.data), receivedAtMs: 2000 + this.seq++ });
    }
  }
  async deleteDocs(collection: string, ids: string[]): Promise<void> {
    for (const id of ids) this.coll(collection).delete(id);
  }
  async queryCollection(collection: string, q: PageQuery): Promise<FirestoreDocSnapshot[]> {
    let docs = [...this.coll(collection).entries()]
      .map(([id, s]) => ({ id, data: s.data, receivedAtMs: s.receivedAtMs }))
      .sort((a, b) => a.receivedAtMs - b.receivedAtMs || a.id.localeCompare(b.id));
    if (q.startAfter) {
      const fromMs = q.startAfter.receivedAtMs - q.lookbackMs;
      docs = docs.filter(
        (d) =>
          d.receivedAtMs > fromMs ||
          (d.receivedAtMs === fromMs && (q.lookbackMs > 0 || d.id > q.startAfter!.id)),
      );
    }
    return docs.slice(0, q.limit);
  }
  async queryEventsByDevice(): Promise<FirestoreDocSnapshot[]> {
    return [];
  }
}

function serverIoDoc(local: Notetype, qfmt: string, rev: number): Record<string, unknown> {
  return {
    ...structuredClone(local),
    templates: [{ name: 'Image Occlusion', qfmt, afmt: PREV_AFMT }],
    css: PREV_CSS,
    rev,
    updatedBy: 'other-device',
  } as unknown as Record<string, unknown>;
}

describe('template migration across sync (two devices)', () => {
  it("a customised server template survives this device's pristine migrated copy", async () => {
    const persistence = await seedStoredIo(
      { name: 'Image Occlusion', qfmt: PREV_QFMT, afmt: PREV_AFMT, css: PREV_CSS, rev: 1 },
      [[`notetypes:${NT_IMAGE_OCCLUSION}`, 1]],
    );
    const col = await loadWithFingerprint(persistence);
    // Load migrated the untouched local copy; it is still pristine.
    expect(col.notetypes.get(NT_IMAGE_OCCLUSION)!.templates[0].qfmt).toContain('could not be drawn');
    expect(col.syncJournal.get(`notetypes:${NT_IMAGE_OCCLUSION}`)).toBe(1);

    const backend = new FakeBackend();
    const uid = col.notetypes.get(NT_IMAGE_OCCLUSION)!.uid;
    backend.seed('notetypes', uid, serverIoDoc(col.notetypes.get(NT_IMAGE_OCCLUSION)!, CUSTOM_QFMT, 5));

    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => 1_700_000_000_000 });
    await client.sync();

    // The pre-pull push held the pristine note type back, the pull
    // adopted the customised copy, and the release push wrote it
    // back unchanged: customised on both sides.
    expect(col.notetypes.get(NT_IMAGE_OCCLUSION)!.templates[0].qfmt).toBe(CUSTOM_QFMT);
    const server = backend.doc('notetypes', uid) as unknown as Notetype;
    expect(server.templates[0].qfmt).toBe(CUSTOM_QFMT);
    expect(server.rev).toBe(5);
  });

  it('an untouched server template ends up migrated locally and on the server', async () => {
    const persistence = await seedStoredIo(
      { name: 'Image Occlusion', qfmt: PREV_QFMT, afmt: PREV_AFMT, css: PREV_CSS, rev: 1 },
      [[`notetypes:${NT_IMAGE_OCCLUSION}`, 1]],
    );
    const col = await loadWithFingerprint(persistence);
    const backend = new FakeBackend();
    const uid = col.notetypes.get(NT_IMAGE_OCCLUSION)!.uid;
    backend.seed('notetypes', uid, serverIoDoc(col.notetypes.get(NT_IMAGE_OCCLUSION)!, PREV_QFMT, 1));

    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => 1_700_000_000_000 });
    await client.sync();

    // Pull adopted the previous template, the post-pull migration
    // updated it locally, and the release push carried the current
    // template to the server.
    expect(col.notetypes.get(NT_IMAGE_OCCLUSION)!.templates[0].qfmt).toContain('could not be drawn');
    const server = backend.doc('notetypes', uid) as unknown as Notetype;
    expect(server.templates[0].qfmt).toContain('could not be drawn');
    expect(server.css).toContain('#f9d976');
  });
});
