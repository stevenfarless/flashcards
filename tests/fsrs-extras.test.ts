import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_CONFIG_ID, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { DEFAULT_W, intervalFor, nextMemoryState } from '../src/core/fsrs';
import { NT_BASIC } from '../src/core/notetypes';
import { simulateRetention, type SimCard } from '../src/core/simulator';
import { CardState, RevlogType, type Revlog } from '../src/core/types';
import { dayOf } from '../src/core/time';

const T0 = new Date(2026, 9, 29, 12, 0, 0).getTime();
const DAY = 86_400_000;

function revlog(id: number, cardId: number, ease: 1 | 2 | 3 | 4, type: RevlogType, ivl: number): Revlog {
  return { id, cardId, occurredAt: id, ease, ivl, lastIvl: 0, factor: 500, time: 0, type, eventId: `ev-${id}`, v: 1 };
}

/**
 * One review card whose history is Good, then Good 3 days later, then Good
 * 10 days later (last review 20 days before T0), but whose stored
 * scheduling is stale: interval 999, due far in the future, no memory
 * state. Plus one new card that must be left alone.
 */
async function seed() {
  const col = new Collection(new MemoryPersistence());
  col.clock = () => T0;
  await col.load();
  const note = col.addNote(NT_BASIC, ['q', 'a'], [], DEFAULT_DECK_ID);
  const card = col.cardsOfNote(note.id)[0];
  const other = col.addNote(NT_BASIC, ['q2', 'a2'], [], DEFAULT_DECK_ID);
  const newCard = col.cardsOfNote(other.id)[0];
  const lastReview = T0 - 20 * DAY;
  col.bulk('seed', (api) => {
    api.putCard({
      ...card,
      state: CardState.Review,
      due: col.today + 999,
      ivl: 999,
      ease: 2.5,
      reps: 3,
      lastReview,
    });
    api.putRevlog(revlog(lastReview - 13 * DAY, card.id, 3, RevlogType.Learn, -600));
    api.putRevlog(revlog(lastReview - 10 * DAY, card.id, 3, RevlogType.Review, 3));
    api.putRevlog(revlog(lastReview, card.id, 3, RevlogType.Review, 10));
  });
  return { col, cardId: card.id, newCardId: newCard.id, lastReview };
}

describe('rescheduleAllFsrs (#46)', () => {
  it('recomputes memory state, interval and due from history; idempotent; patch event recorded', async () => {
    const { col, cardId, newCardId, lastReview } = await seed();
    const eventsBefore = col.events.size;
    const r = col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    expect(r).toEqual({ examined: 1, changed: 1 });

    let mem = nextMemoryState(DEFAULT_W, null, 0, 3);
    mem = nextMemoryState(DEFAULT_W, mem, 3, 3);
    mem = nextMemoryState(DEFAULT_W, mem, 10, 3);
    const ivl = Math.max(1, Math.round(intervalFor(DEFAULT_W, mem.stability, 0.9)));
    const card = col.cards.get(cardId)!;
    expect(card.stability).toBeCloseTo(mem.stability, 9);
    expect(card.difficulty).toBeCloseTo(mem.difficulty, 9);
    expect(card.ivl).toBe(ivl);
    expect(card.due).toBe(dayOf(lastReview, col.settings.rolloverHour) + ivl);
    // The new card is untouched.
    expect(col.cards.get(newCardId)!.state).toBe(CardState.New);

    // One manual patch event carries the change for sync.
    const created = [...col.events.values()].slice(eventsBefore);
    expect(created).toHaveLength(1);
    expect(created[0].kind).toBe('manual');
    expect(created[0].manual).toMatchObject({ action: 'patch' });

    // Idempotent: a second run changes and writes nothing.
    expect(col.rescheduleAllFsrs(DEFAULT_CONFIG_ID)).toEqual({ examined: 1, changed: 0 });
    expect(col.events.size).toBe(eventsBefore + 1);
  });

  it('undo restores the previous scheduling', async () => {
    const { col, cardId } = await seed();
    const before = { ...col.cards.get(cardId)! };
    col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    expect(col.cards.get(cardId)!.due).not.toBe(before.due);
    expect(col.undoLabel).toBe('Reschedule cards');
    col.undo();
    const restored = col.cards.get(cardId)!;
    expect(restored.due).toBe(before.due);
    expect(restored.ivl).toBe(before.ivl);
    expect(restored.stability).toBeUndefined();
  });

  it('honours the deck desired-retention override and max interval', async () => {
    const { col, cardId, lastReview } = await seed();
    col.setDeckDesiredRetention(DEFAULT_DECK_ID, 0.8);
    const conf = col.configFor(DEFAULT_DECK_ID);
    col.saveConfig({ ...conf, maxIvl: 5 });
    col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    const card = col.cards.get(cardId)!;
    expect(card.ivl).toBe(5);
    expect(card.due).toBe(dayOf(lastReview, col.settings.rolloverHour) + 5);
  });

  it('parameter change moves due dates; other presets are untouched', async () => {
    const { col, cardId } = await seed();
    col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    const dueDefault = col.cards.get(cardId)!.due;
    const conf = col.configFor(DEFAULT_DECK_ID);
    // Much larger initial stabilities: intervals grow.
    col.saveConfig({ ...conf, fsrsParams: DEFAULT_W.map((x, i) => (i < 4 ? x * 4 : x)) });
    expect(col.rescheduleAllFsrs(999999)).toEqual({ examined: 0, changed: 0 });
    expect(col.rescheduleAllFsrs(DEFAULT_CONFIG_ID).changed).toBe(1);
    expect(col.cards.get(cardId)!.due).toBeGreaterThan(dueDefault);
  });
});

describe('rescheduleAllFsrs anchoring (#46 review)', () => {
  it('a preview (Filtered factor 0) review does not move the anchor', async () => {
    const { col, cardId, lastReview } = await seed();
    col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    const due = col.cards.get(cardId)!.due;
    // Preview yesterday in a non-rescheduling filtered deck.
    col.bulk('preview', (api) => {
      api.putRevlog({ ...revlog(T0 - DAY, cardId, 3, RevlogType.Filtered, 0), factor: 0 });
    });
    expect(col.rescheduleAllFsrs(DEFAULT_CONFIG_ID)).toEqual({ examined: 1, changed: 0 });
    expect(col.cards.get(cardId)!.due).toBe(due);
    expect(lastReview).toBeLessThan(T0 - DAY);
  });

  it('history before a forget does not anchor a set-due-date card in the past', async () => {
    const { col, cardId } = await seed();
    // Forget, then set due date +30: a review card with only pre-forget
    // rated history. Reschedule must anchor near the manual due, not the
    // pre-forget review 20 days ago.
    col.forget([cardId]);
    col.setDueDate([cardId], 30);
    const manual = col.cards.get(cardId)!;
    // Simulate an imported card: the importer sets lastReview from the
    // latest rated row, i.e. the pre-forget review. The anchor must not
    // use it when revlog rows exist.
    col.bulk('imported', (api) => api.putCard({ ...manual, lastReview: T0 - 20 * DAY }));
    col.rescheduleAllFsrs(DEFAULT_CONFIG_ID);
    const card = col.cards.get(cardId)!;
    // Anchor is due - ivl (today), so due = today + recomputed interval.
    expect(card.due).toBe(col.today + card.ivl);
    expect(card.due).toBeGreaterThan(col.today);
  });

  it('suspended review cards are rescheduled; learning cards are skipped', async () => {
    const { col, cardId, newCardId } = await seed();
    col.setSuspended([cardId], true);
    col.bulk('learn', (api) => {
      const c = col.cards.get(newCardId)!;
      api.putCard({ ...c, state: CardState.Learning, due: T0 + 600_000, ivl: 0 });
    });
    expect(col.rescheduleAllFsrs(DEFAULT_CONFIG_ID)).toEqual({ examined: 1, changed: 1 });
    expect(col.cards.get(newCardId)!.due).toBe(T0 + 600_000);
  });
});

describe('simulateRetention (#46)', () => {
  const cards: SimCard[] = Array.from({ length: 500 }, (_, i) => ({
    stability: 5 + (i % 50),
    difficulty: 5,
    dueInDays: i % 30,
    elapsedDays: i % 30,
  }));

  it('higher retention costs more reviews and memorizes more', () => {
    const lo = simulateRetention(DEFAULT_W, cards, 0.8, { newPerDay: 10 });
    const mid = simulateRetention(DEFAULT_W, cards, 0.9, { newPerDay: 10 });
    const hi = simulateRetention(DEFAULT_W, cards, 0.95, { newPerDay: 10 });
    expect(lo.reviewsPerDay).toBeLessThan(mid.reviewsPerDay);
    expect(mid.reviewsPerDay).toBeLessThan(hi.reviewsPerDay);
    expect(lo.memorized).toBeLessThan(hi.memorized);
    expect(mid.cards).toBe(500 + 3650);
    expect(mid.memorized).toBeLessThanOrEqual(mid.cards);
    expect(mid.totalReviews).toBe(Math.round(mid.reviewsPerDay * 365));
  });

  it('is deterministic and handles empty input', () => {
    const a = simulateRetention(DEFAULT_W, cards, 0.9, { newPerDay: 5 });
    const b = simulateRetention(DEFAULT_W, cards, 0.9, { newPerDay: 5 });
    expect(a).toEqual(b);
    const empty = simulateRetention(DEFAULT_W, [], 0.9);
    expect(empty).toMatchObject({ totalReviews: 0, reviewsPerDay: 0, memorized: 0, cards: 0 });
    const newOnly = simulateRetention(DEFAULT_W, [], 0.9, { newPerDay: 20, days: 30 });
    expect(newOnly.cards).toBe(600);
    expect(newOnly.totalReviews).toBeGreaterThan(0);
  });

  it('overdue cards are reviewed today, not dropped', () => {
    const overdue: SimCard[] = [{ stability: 10, difficulty: 5, dueInDays: -100, elapsedDays: 110 }];
    const r = simulateRetention(DEFAULT_W, overdue, 0.9, { days: 30 });
    expect(r.totalReviews).toBeGreaterThanOrEqual(1);
    expect(r.memorized).toBeGreaterThan(0);
  });
});
