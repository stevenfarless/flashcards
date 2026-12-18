import { describe, expect, it } from 'vitest';
import { Collection, intersperse } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC, NT_REVERSED } from '../src/core/notetypes';
import { CardState, type Card, type DeckConfig } from '../src/core/types';
import { dayStart } from '../src/core/time';

// Queue order parity with Anki (#181), against Anki commit 2f4046bf:
// deckconfig defaults gather=Deck, sort=Template, review order=Day,
// new/interday mix=MixWithReviews; queue/builder/{gathering,sorting,
// intersperser}.rs and storage/card/mod.rs review_order_sql.

const T0 = new Date(2026, 9, 29, 12, 0, 0).getTime();

async function make() {
  const col = new Collection(new MemoryPersistence());
  col.clock = () => T0;
  await col.load();
  const deck = col.getOrCreateDeck('Deck');
  return { col, deck };
}

function setConf(col: Collection, deckId: number, patch: Partial<DeckConfig>) {
  col.saveConfig({ ...col.configFor(deckId), ...patch });
}

/** Labels a card as `front:ord` so sequences read as note/template pairs. */
function label(col: Collection, card: Card): string {
  return `${col.notes.get(card.noteId)!.fields[0]}:${card.ord}`;
}

function upNextLabels(col: Collection, deckId: number, limit = 50): string[] {
  return col.upNext(deckId, limit).map((u) => label(col, u.card));
}

/** Serves a whole session, answering Easy, and returns the served sequence. */
async function serveAll(col: Collection, deckId: number): Promise<{ label: string; queue: string }[]> {
  const s = col.startSession(deckId);
  const out: { label: string; queue: string }[] = [];
  for (let i = 0; i < 100; i++) {
    const n = col.nextCard(s);
    if (n.kind !== 'card') break;
    out.push({ label: label(col, n.card), queue: n.queue });
    await col.answer(n.card.id, 4, 1000, s);
  }
  return out;
}

function patchCards(col: Collection, patches: Partial<Card>[]) {
  const cards = [...col.cards.values()].sort((a, b) => a.id - b.id);
  col.bulk('setup', (api) => {
    patches.forEach((patch, i) => api.putCard({ ...cards[i], ...patch }));
  });
  return cards;
}

describe('intersperser (#181)', () => {
  it('matches Anki intersperser test vectors', () => {
    // queue/builder/intersperser.rs `interspersing` test.
    expect(intersperse([1, 2, 3], [11, 22, 33])).toEqual([1, 11, 2, 22, 3, 33]);
    expect(intersperse([1, 2, 3], [11, 22])).toEqual([1, 11, 2, 22, 3]);
    expect(intersperse([1, 2, 3], [11, 22, 33, 44, 55, 66])).toEqual([11, 1, 22, 33, 2, 44, 55, 3, 66]);
    expect(intersperse([1, 2, 3], [11, 22, 33, 44, 55, 66, 77, 88])).toEqual([
      11, 22, 1, 33, 44, 2, 55, 66, 3, 77, 88,
    ]);
    expect(intersperse([1, 2, 3], [])).toEqual([1, 2, 3]);
    expect(intersperse([], [11, 22])).toEqual([11, 22]);
  });

  it('puts 1 new card after 5 of 10 reviews, not last', () => {
    const reviews = Array.from({ length: 10 }, (_, i) => `r${i}`);
    expect(intersperse(reviews, ['new'])).toEqual([
      'r0', 'r1', 'r2', 'r3', 'r4', 'new', 'r5', 'r6', 'r7', 'r8', 'r9',
    ]);
  });
});

describe('new-card order (#181)', () => {
  it('defaults to template order: all first-template cards before second-template', async () => {
    const { col, deck } = await make();
    for (const f of ['A', 'B', 'C']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    expect(upNextLabels(col, deck.id)).toEqual(['A:0', 'B:0', 'C:0', 'A:1', 'B:1', 'C:1']);
    const served = await serveAll(col, deck.id);
    expect(served.map((x) => x.label)).toEqual(['A:0', 'B:0', 'C:0', 'A:1', 'B:1', 'C:1']);
  });

  it('applies the daily limit in gather order, before the template sort', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { newPerDay: 2 });
    for (const f of ['A', 'B']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    // Gathered deck-by-deck in position order (A:0, A:1, B:0, B:1) and
    // limited there, as in Anki; sorting first would give A:0, B:0.
    expect(col.counts(deck.id).new).toBe(2);
    expect(upNextLabels(col, deck.id)).toEqual(['A:0', 'A:1']);
  });

  it('gathers deck by deck across subdecks, then sorts by template', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    const child1 = col.getOrCreateDeck('P::A');
    const child2 = col.getOrCreateDeck('P::B');
    col.addNote(NT_REVERSED, ['own', 'x'], [], parent.id);
    col.addNote(NT_REVERSED, ['a1', 'x'], [], child1.id);
    col.addNote(NT_REVERSED, ['b1', 'x'], [], child2.id);
    expect(upNextLabels(col, parent.id)).toEqual([
      'own:0', 'a1:0', 'b1:0', 'own:1', 'a1:1', 'b1:1',
    ]);
  });

  it('bury-new excludes later siblings at queue build under template order', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { buryNew: true, newPerDay: 10 });
    for (const f of ['A', 'B', 'C']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    expect(upNextLabels(col, deck.id)).toEqual(['A:0', 'B:0', 'C:0']);
  });

  it('sort order none preserves gather order (note by note)', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { newSort: 'none' });
    for (const f of ['A', 'B']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    expect(upNextLabels(col, deck.id)).toEqual(['A:0', 'A:1', 'B:0', 'B:1']);
  });

  it('template-then-random keeps template groups; random modes are stable within a day', async () => {
    const { col, deck } = await make();
    for (const f of ['A', 'B', 'C', 'D']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    setConf(col, deck.id, { newSort: 'templateRandom' });
    const first = upNextLabels(col, deck.id);
    expect(first.slice(0, 4).every((l) => l.endsWith(':0'))).toBe(true);
    expect(first.slice(4).every((l) => l.endsWith(':1'))).toBe(true);
    expect(upNextLabels(col, deck.id)).toEqual(first);

    setConf(col, deck.id, { newSort: 'randomNoteTemplate' });
    const byNote = upNextLabels(col, deck.id);
    // Siblings consecutive, template order inside each note.
    for (let i = 0; i < byNote.length; i += 2) {
      expect(byNote[i][0]).toBe(byNote[i + 1][0]);
      expect(byNote[i].endsWith(':0')).toBe(true);
    }
    expect(upNextLabels(col, deck.id)).toEqual(byNote);

    setConf(col, deck.id, { newSort: 'randomCard' });
    const random = upNextLabels(col, deck.id);
    expect([...random].sort()).toEqual([...first].sort());
    expect(upNextLabels(col, deck.id)).toEqual(random);
  });

  it('gather priorities order the pool across subdecks', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    const child = col.getOrCreateDeck('P::A');
    // Positions interleave across decks: own gets 1 and 3, child 2 and 4.
    col.addNote(NT_BASIC, ['own1', 'x'], [], parent.id);
    col.addNote(NT_BASIC, ['child1', 'x'], [], child.id);
    col.addNote(NT_BASIC, ['own2', 'x'], [], parent.id);
    col.addNote(NT_BASIC, ['child2', 'x'], [], child.id);

    setConf(col, parent.id, { newSort: 'none', newGather: 'deck' });
    expect(upNextLabels(col, parent.id)).toEqual(['own1:0', 'own2:0', 'child1:0', 'child2:0']);

    setConf(col, parent.id, { newSort: 'none', newGather: 'lowestPosition' });
    expect(upNextLabels(col, parent.id)).toEqual(['own1:0', 'child1:0', 'own2:0', 'child2:0']);

    setConf(col, parent.id, { newSort: 'none', newGather: 'highestPosition' });
    expect(upNextLabels(col, parent.id)).toEqual(['child2:0', 'own2:0', 'child1:0', 'own1:0']);

    setConf(col, parent.id, { newSort: 'none', newGather: 'randomNotes' });
    const random = upNextLabels(col, parent.id);
    expect([...random].sort()).toEqual(['child1:0', 'child2:0', 'own1:0', 'own2:0']);
    expect(upNextLabels(col, parent.id)).toEqual(random);
  });

  it('a stored preset without the new fields reads as the Anki defaults, unrewritten', async () => {
    const { col, deck } = await make();
    const conf = col.configFor(deck.id);
    const legacy = { ...conf };
    delete legacy.newSort;
    delete legacy.newGather;
    delete legacy.reviewSort;
    delete legacy.interdayMix;
    col.saveConfig(legacy);
    for (const f of ['A', 'B']) col.addNote(NT_REVERSED, [f, f.toLowerCase()], [], deck.id);
    expect(upNextLabels(col, deck.id)).toEqual(['A:0', 'B:0', 'A:1', 'B:1']);
    // Reading the queue did not rewrite the stored preset.
    expect(col.configFor(deck.id).newSort).toBeUndefined();
  });

  it('legacy stored newGather random reads as random cards', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { newGather: 'random', newSort: 'none' });
    for (const f of ['A', 'B', 'C', 'D']) col.addNote(NT_BASIC, [f, 'x'], [], deck.id);
    const order = upNextLabels(col, deck.id);
    expect([...order].sort()).toEqual(['A:0', 'B:0', 'C:0', 'D:0']);
    expect(upNextLabels(col, deck.id)).toEqual(order);
  });

  it('random insertion order assigns a shared random position per note', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { newOrder: 'random' });
    col.addNote(NT_REVERSED, ['A', 'a'], [], deck.id);
    const cards = col.cardsOfNote([...col.notes.values()][0].id);
    expect(cards).toHaveLength(2);
    expect(cards[0].due).toBe(cards[1].due);
    expect(cards[0].due).toBeGreaterThanOrEqual(1);
    expect(cards[0].due).toBeLessThan(1000);
  });
});

describe('mix spacing and the cached queue (#181)', () => {
  async function reviewsAndNew(nReviews: number, nNew: number) {
    const { col, deck } = await make();
    for (let i = 0; i < nReviews; i++) col.addNote(NT_BASIC, [`r${i}`, 'x'], [], deck.id);
    for (let i = 0; i < nNew; i++) col.addNote(NT_BASIC, [`n${i}`, 'x'], [], deck.id);
    patchCards(
      col,
      Array.from({ length: nReviews }, (_, i) => ({
        state: CardState.Review,
        ivl: 5,
        ease: 2.5,
        due: col.today - nReviews + i,
      })),
    );
    return { col, deck };
  }

  it('serves 10 reviews + 1 new with the new card after 5 reviews', async () => {
    const { col, deck } = await reviewsAndNew(10, 1);
    const served = await serveAll(col, deck.id);
    expect(served.map((x) => x.queue)).toEqual([
      'review', 'review', 'review', 'review', 'review',
      'new',
      'review', 'review', 'review', 'review', 'review',
    ]);
    expect(served[5].label).toBe('n0:0');
  });

  it('spacing is fixed at queue build, not recomputed from the remaining queues', async () => {
    const { col, deck } = await reviewsAndNew(10, 2);
    // Intersperser: ratio 11/3, new cards after 3 and 7 reviews.
    // Recomputing per pick (the old behavior) drifted the second new
    // card later as the queues shrank.
    const served = await serveAll(col, deck.id);
    expect(served.map((x) => x.queue)).toEqual([
      'review', 'review', 'review', 'new',
      'review', 'review', 'review', 'review', 'new',
      'review', 'review', 'review',
    ]);
  });

  it('new/review mix before and after still chain the queues', async () => {
    const { col, deck } = await reviewsAndNew(2, 1);
    setConf(col, deck.id, { newMix: 'before' });
    expect(col.upNext(deck.id, 3).map((u) => u.queue)).toEqual(['new', 'review', 'review']);
    setConf(col, deck.id, { newMix: 'after' });
    expect(col.upNext(deck.id, 3).map((u) => u.queue)).toEqual(['review', 'review', 'new']);
  });

  it('day-learning intersperses with reviews at the fixed ratio', async () => {
    const { col, deck } = await make();
    for (let i = 0; i < 11; i++) col.addNote(NT_BASIC, [`c${i}`, 'x'], [], deck.id);
    // 3 reviews, then 8 day-learning: Anki's intersperser vector with
    // one=reviews, two=day-learning gives D D R D D R D D R D D.
    patchCards(col, [
      ...Array.from({ length: 3 }, (_, i) => ({
        state: CardState.Review,
        ivl: 5,
        ease: 2.5,
        due: col.today - 3 + i,
      })),
      ...Array.from({ length: 8 }, () => ({
        state: CardState.Relearning,
        step: 0,
        ivl: 5,
        ease: 2.5,
        due: dayStart(col.today, 4),
      })),
    ]);
    const served = await serveAll(col, deck.id);
    expect(served.map((x) => x.queue)).toEqual([
      'learn', 'learn', 'review', 'learn', 'learn', 'review',
      'learn', 'learn', 'review', 'learn', 'learn',
    ]);
  });

  it('interday mix after/before chains day-learning around reviews', async () => {
    const { col, deck } = await make();
    col.addNote(NT_BASIC, ['r', 'x'], [], deck.id);
    col.addNote(NT_BASIC, ['d', 'x'], [], deck.id);
    patchCards(col, [
      { state: CardState.Review, ivl: 5, ease: 2.5, due: col.today },
      { state: CardState.Relearning, step: 0, ivl: 5, ease: 2.5, due: dayStart(col.today, 4) },
    ]);
    setConf(col, deck.id, { interdayMix: 'after' });
    expect(col.upNext(deck.id, 2).map((u) => u.queue)).toEqual(['review', 'learn']);
    setConf(col, deck.id, { interdayMix: 'before' });
    expect(col.upNext(deck.id, 2).map((u) => u.queue)).toEqual(['learn', 'review']);
  });

  it('replacement cards do not enter mid-session; custom study rebuilds the queue', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { buryNew: true, newPerDay: 2 });
    col.addNote(NT_REVERSED, ['A', 'a'], [], deck.id);
    col.addNote(NT_REVERSED, ['B', 'b'], [], deck.id);
    col.addNote(NT_BASIC, ['C', 'c'], [], deck.id);
    // Gathered: A:0, B:0 (siblings excluded, C past the limit).
    const s = col.startSession(deck.id);
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(label(col, first.card)).toBe('A:0');
    await col.answer(first.card.id, 4, 1000, s);
    // Answering A buries A:1 and frees a daily-limit slot that a fresh
    // gather would fill with C:0. The cached queue does not, and the
    // session counts agree with what will be served.
    expect(col.counts(deck.id, s).new).toBe(1);
    const second = col.nextCard(s);
    if (second.kind !== 'card') throw new Error('expected card');
    expect(label(col, second.card)).toBe('B:0');
    await col.answer(second.card.id, 4, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    // Custom study is a queue-rebuilding operation, as in Anki.
    col.extendLimits(deck.id, 1, 0);
    const third = col.nextCard(s);
    if (third.kind !== 'card') throw new Error('expected card');
    expect(label(col, third.card)).toBe('C:0');
  });

  it('day-learning answered Again into a future day does not re-serve from the cache', async () => {
    const { col, deck } = await make();
    setConf(col, deck.id, { relearnSteps: [1440] });
    col.addNote(NT_BASIC, ['d', 'x'], [], deck.id);
    patchCards(col, [
      { state: CardState.Relearning, step: 0, ivl: 5, ease: 2.5, due: dayStart(col.today, 4) },
    ]);
    const s = col.startSession(deck.id);
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('learn');
    await col.answer(first.card.id, 1, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(deck.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  it('peeked nextCard is stable and counts match the cached queue', async () => {
    const { col, deck } = await reviewsAndNew(3, 2);
    const s = col.startSession(deck.id);
    const a = col.nextCard(s);
    const b = col.nextCard(s);
    expect(a.kind === 'card' && b.kind === 'card' && a.card.id).toBe(b.kind === 'card' ? b.card.id : -1);
    expect(col.counts(deck.id, s)).toEqual({ new: 2, learn: 0, review: 3 });
  });
});

describe('filtered subdeck in a parent queue (#181)', () => {
  it('day-learning in a filtered subdeck is counted and served once', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    col.addNote(NT_BASIC, ['d', 'x'], ['x'], parent.id);
    patchCards(col, [
      { state: CardState.Relearning, step: 0, ivl: 5, ease: 2.5, due: dayStart(col.today, 4) },
    ]);
    col.createFiltered('P::F', { search: 'tag:x', limit: 10, order: 'due', reschedule: true });
    expect(col.counts(parent.id)).toEqual({ new: 0, learn: 1, review: 0 });
    const up = col.upNext(parent.id, 5);
    expect(up).toHaveLength(1);
    expect(up[0].queue).toBe('learn');
    // The session must serve what the counts and up-next list promise:
    // gathering recurses into the filtered subdeck, so its cards are in
    // the parent queue even though they carry an `odid`.
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 1, review: 0 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('learn');
    expect(label(col, first.card)).toBe('d:0');
    await col.answer(first.card.id, 4, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  it('review in a filtered subdeck is counted and served once, even before its original due', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    col.addNote(NT_BASIC, ['r', 'x'], ['x'], parent.id);
    patchCards(col, [{ state: CardState.Review, ivl: 5, ease: 2.5, due: col.today + 5 }]);
    col.createFiltered('P::F', { search: 'tag:x', limit: 10, order: 'due', reschedule: true });
    expect(col.counts(parent.id)).toEqual({ new: 0, learn: 0, review: 1 });
    expect(upNextLabels(col, parent.id)).toEqual(['r:0']);
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 1 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('review');
    expect(label(col, first.card)).toBe('r:0');
    await col.answer(first.card.id, 4, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  it('new card in a filtered subdeck is counted and served once', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    col.addNote(NT_BASIC, ['n', 'x'], ['x'], parent.id);
    col.createFiltered('P::F', { search: 'tag:x', limit: 10, order: 'due', reschedule: true });
    expect(col.counts(parent.id)).toEqual({ new: 1, learn: 0, review: 0 });
    expect(upNextLabels(col, parent.id)).toEqual(['n:0']);
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 1, learn: 0, review: 0 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('new');
    expect(label(col, first.card)).toBe('n:0');
    await col.answer(first.card.id, 4, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  // A preview (non-rescheduling) descendant's card returns home
  // unchanged when answered in a parent session, so eligibility
  // re-derived from the card alone would serve it a second time, that
  // time rescheduling. It must serve once per cached queue: the
  // preview answer is the serve, and session counts drop to zero.
  async function previewInParent(patch?: Partial<Card>) {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    col.addNote(NT_BASIC, ['c', 'x'], ['x'], parent.id);
    if (patch) patchCards(col, [patch]);
    const before = { ...[...col.cards.values()][0] };
    const filtered = col.createFiltered('P::F', {
      search: 'tag:x',
      limit: 10,
      order: 'due',
      reschedule: false,
    });
    return { col, parent, filtered, before };
  }

  it('preview new card in a filtered subdeck serves once in a parent session', async () => {
    const { col, parent, before } = await previewInParent();
    expect(col.counts(parent.id)).toEqual({ new: 1, learn: 0, review: 0 });
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 1, learn: 0, review: 0 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('new');
    await col.answer(first.card.id, 3, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    // Returned home unrescheduled: still new at its original position.
    const after = col.cards.get(before.id)!;
    expect(after).toMatchObject({ deckId: parent.id, state: CardState.New, due: before.due, reps: 0 });
    expect(after.odid).toBeUndefined();
    expect(after.odue).toBeUndefined();
  });

  it('preview review card in a filtered subdeck serves once in a parent session', async () => {
    const probe = await make();
    const { col, parent, before } = await previewInParent({
      state: CardState.Review,
      ivl: 5,
      ease: 2.5,
      due: probe.col.today,
      reps: 3,
    });
    expect(col.counts(parent.id)).toEqual({ new: 0, learn: 0, review: 1 });
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 1 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('review');
    await col.answer(first.card.id, 3, 1000, s);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.nextCard(s).kind).toBe('done');
    const after = col.cards.get(before.id)!;
    expect(after).toMatchObject({
      deckId: parent.id,
      state: CardState.Review,
      due: before.due,
      ivl: 5,
      reps: 3,
    });
    expect(after.odid).toBeUndefined();
    expect(after.odue).toBeUndefined();
    // The one answer recorded is the preview row, factor 0.
    const rows = [...col.revlog.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0].factor).toBe(0);
  });

  it('preview review held back by Again still serves only as preview in a parent session', async () => {
    const probe = await make();
    const { col, parent, before } = await previewInParent({
      state: CardState.Review,
      ivl: 5,
      ease: 2.5,
      due: probe.col.today,
      reps: 3,
    });
    const s = col.startSession(parent.id);
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    await col.answer(first.card.id, 1, 1000, s);
    // Held back in the preview deck for 60 seconds, then counted and
    // served once as learn, still as preview.
    expect(col.nextCard(s).kind).toBe('wait');
    col.clock = () => T0 + 61_000;
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 1, review: 0 });
    const second = col.nextCard(s);
    if (second.kind !== 'card') throw new Error('expected card');
    expect(second.card.id).toBe(before.id);
    expect(col.cards.get(before.id)!.deckId).not.toBe(parent.id);
    await col.answer(second.card.id, 3, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.cards.get(before.id)).toMatchObject({ deckId: parent.id, due: before.due, reps: 3 });
  });

  it('preview day-learning in a filtered subdeck serves once in a parent session', async () => {
    const probe = await make();
    const { col, parent, before } = await previewInParent({
      state: CardState.Relearning,
      step: 0,
      ivl: 5,
      ease: 2.5,
      due: dayStart(probe.col.today, 4),
      reps: 3,
    });
    expect(col.counts(parent.id)).toEqual({ new: 0, learn: 1, review: 0 });
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 1, review: 0 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('learn');
    await col.answer(first.card.id, 3, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.cards.get(before.id)).toMatchObject({
      deckId: parent.id,
      state: CardState.Relearning,
      due: before.due,
      reps: 3,
    });
  });

  it('preview intraday learning in a filtered subdeck serves once in a parent session', async () => {
    const { col, parent, before } = await previewInParent({
      state: CardState.Relearning,
      step: 0,
      ivl: 5,
      ease: 2.5,
      due: T0,
      reps: 3,
    });
    const s = col.startSession(parent.id);
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 1, review: 0 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    expect(first.queue).toBe('learn');
    await col.answer(first.card.id, 3, 1000, s);
    // Back home due now, it must not re-enter through the fresh
    // intraday-learning list either.
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.cards.get(before.id)).toMatchObject({
      deckId: parent.id,
      state: CardState.Relearning,
      due: T0,
      reps: 3,
    });
  });

  it('preview deck studied directly still serves its cards once, unrescheduled', async () => {
    const probe = await make();
    const { col, parent, filtered, before } = await previewInParent({
      state: CardState.Review,
      ivl: 5,
      ease: 2.5,
      due: probe.col.today,
      reps: 3,
    });
    const s = col.startSession(filtered.id);
    expect(col.counts(filtered.id, s)).toEqual({ new: 0, learn: 0, review: 1 });
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected card');
    await col.answer(first.card.id, 3, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    expect(col.counts(filtered.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.cards.get(before.id)).toMatchObject({ deckId: parent.id, due: before.due, reps: 3 });
  });

  it('card pulled out of the studied subtree into a filtered deck elsewhere is not served', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    col.getOrCreateDeck('Q');
    col.addNote(NT_BASIC, ['r', 'x'], ['x'], parent.id);
    patchCards(col, [{ state: CardState.Review, ivl: 5, ease: 2.5, due: col.today }]);
    const s = col.startSession(parent.id);
    const peeked = col.nextCard(s);
    if (peeked.kind !== 'card') throw new Error('expected card');
    expect(label(col, peeked.card)).toBe('r:0');
    col.createFiltered('Q::F', { search: 'tag:x', limit: 10, order: 'due', reschedule: true });
    expect(col.counts(parent.id)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.counts(parent.id, s)).toEqual({ new: 0, learn: 0, review: 0 });
    expect(col.nextCard(s).kind).toBe('done');
  });
});

describe('review order options (#181)', () => {
  async function reviewDeck(patches: Partial<Card>[], names?: string[]) {
    const { col, deck } = await make();
    patches.forEach((_, i) => col.addNote(NT_BASIC, [names?.[i] ?? `c${i}`, 'x'], [], deck.id));
    patchCards(
      col,
      patches.map((p) => ({ state: CardState.Review, ivl: 5, ease: 2.5, due: col.today, ...p })),
    );
    return { col, deck };
  }

  it('interval and ease orders (SM-2)', async () => {
    const { col, deck } = await reviewDeck(
      [
        { ivl: 10, ease: 2.0 },
        { ivl: 3, ease: 2.8 },
        { ivl: 7, ease: 1.5 },
      ],
      ['a', 'b', 'c'],
    );
    col.saveSettings({ scheduler: 'sm2' });
    setConf(col, deck.id, { reviewSort: 'ivlAsc' });
    expect(upNextLabels(col, deck.id)).toEqual(['b:0', 'c:0', 'a:0']);
    setConf(col, deck.id, { reviewSort: 'ivlDesc' });
    expect(upNextLabels(col, deck.id)).toEqual(['a:0', 'c:0', 'b:0']);
    setConf(col, deck.id, { reviewSort: 'easeAsc' });
    expect(upNextLabels(col, deck.id)).toEqual(['c:0', 'a:0', 'b:0']);
    setConf(col, deck.id, { reviewSort: 'easeDesc' });
    expect(upNextLabels(col, deck.id)).toEqual(['b:0', 'a:0', 'c:0']);
  });

  it('ease orders read FSRS difficulty, hardest first for ascending ease', async () => {
    const { col, deck } = await reviewDeck(
      [{ difficulty: 3 }, { difficulty: 8 }, { difficulty: 5 }],
      ['a', 'b', 'c'],
    );
    setConf(col, deck.id, { reviewSort: 'easeAsc' });
    expect(upNextLabels(col, deck.id)).toEqual(['b:0', 'c:0', 'a:0']);
    setConf(col, deck.id, { reviewSort: 'easeDesc' });
    expect(upNextLabels(col, deck.id)).toEqual(['a:0', 'c:0', 'b:0']);
  });

  it('retrievability orders use the stored memory state', async () => {
    const { col, deck } = await reviewDeck(
      [
        { stability: 100, difficulty: 5, lastReview: T0 - 86_400_000 },
        { stability: 2, difficulty: 5, lastReview: T0 - 10 * 86_400_000 },
        { stability: 20, difficulty: 5, lastReview: T0 - 5 * 86_400_000 },
      ],
      ['a', 'b', 'c'],
    );
    setConf(col, deck.id, { reviewSort: 'retrievabilityAsc' });
    expect(upNextLabels(col, deck.id)).toEqual(['b:0', 'c:0', 'a:0']);
    setConf(col, deck.id, { reviewSort: 'retrievabilityDesc' });
    expect(upNextLabels(col, deck.id)).toEqual(['a:0', 'c:0', 'b:0']);
    // Without FSRS, retrievability order falls back to due order, as in Anki.
    col.saveSettings({ scheduler: 'sm2' });
    const dueOrder = upNextLabels(col, deck.id);
    setConf(col, deck.id, { reviewSort: 'due' });
    expect(upNextLabels(col, deck.id)).toEqual(dueOrder);
  });

  it('relative overdueness (SM-2) puts the most overdue relative to interval first', async () => {
    // a: due today, ivl 10. b: 5 days overdue, ivl 5 (elapsed 10 = 2x).
    // c: 5 days overdue, ivl 20 (elapsed 25 = 1.25x).
    const probe = await make();
    const today = probe.col.today;
    const { col: c2, deck: d2 } = await reviewDeck(
      [
        { ivl: 10, due: today },
        { ivl: 5, due: today - 5 },
        { ivl: 20, due: today - 5 },
      ],
      ['a', 'b', 'c'],
    );
    c2.saveSettings({ scheduler: 'sm2' });
    setConf(c2, d2.id, { reviewSort: 'relativeOverdueness' });
    expect(upNextLabels(c2, d2.id)).toEqual(['b:0', 'c:0', 'a:0']);
  });

  it('added and reverse-added order by note, then template', async () => {
    const { col, deck } = await reviewDeck([{}, {}, {}], ['a', 'b', 'c']);
    setConf(col, deck.id, { reviewSort: 'added' });
    expect(upNextLabels(col, deck.id)).toEqual(['a:0', 'b:0', 'c:0']);
    setConf(col, deck.id, { reviewSort: 'reverseAdded' });
    expect(upNextLabels(col, deck.id)).toEqual(['c:0', 'b:0', 'a:0']);
  });

  it('day-then-deck and deck-then-day', async () => {
    const { col } = await make();
    const parent = col.getOrCreateDeck('P');
    const child = col.getOrCreateDeck('P::A');
    col.addNote(NT_BASIC, ['ownLate', 'x'], [], parent.id);
    col.addNote(NT_BASIC, ['childEarly', 'x'], [], child.id);
    col.addNote(NT_BASIC, ['ownEarly', 'x'], [], parent.id);
    const cards = [...col.cards.values()].sort((a, b) => a.id - b.id);
    col.bulk('setup', (api) => {
      const dues = [col.today, col.today - 2, col.today - 2];
      cards.forEach((c, i) =>
        api.putCard({ ...c, state: CardState.Review, ivl: 5, ease: 2.5, due: dues[i] }),
      );
    });
    setConf(col, parent.id, { reviewSort: 'dayDeck' });
    expect(upNextLabels(col, parent.id)).toEqual(['ownEarly:0', 'childEarly:0', 'ownLate:0']);
    setConf(col, parent.id, { reviewSort: 'deckDay' });
    expect(upNextLabels(col, parent.id)).toEqual(['ownEarly:0', 'ownLate:0', 'childEarly:0']);
  });

  it('due order tie-break is stable across rebuilds', async () => {
    const { col, deck } = await reviewDeck([{}, {}, {}, {}], ['a', 'b', 'c', 'd']);
    const first = upNextLabels(col, deck.id);
    expect([...first].sort()).toEqual(['a:0', 'b:0', 'c:0', 'd:0']);
    expect(upNextLabels(col, deck.id)).toEqual(first);
    setConf(col, deck.id, { reviewSort: 'random' });
    const random = upNextLabels(col, deck.id);
    expect([...random].sort()).toEqual(['a:0', 'b:0', 'c:0', 'd:0']);
    expect(upNextLabels(col, deck.id)).toEqual(random);
  });
});
