import { describe, expect, it } from 'vitest';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import {
  balancedIvl,
  constrainedFuzzBounds,
  constrainedIvl,
  DEFAULT_CONFIG,
  easyDaysOf,
  LOAD_BALANCE_DAYS,
  nextStates,
  seededRandom,
  type LoadBalancerSnapshot,
  type SchedContext,
} from '../src/core/scheduler';
import { dayOf } from '../src/core/time';
import { CardState, type Card, type DeckConfig } from '../src/core/types';

// Thursday 2026-10-29, noon; rollover 4am.
const NOW = new Date(2026, 9, 29, 12, 0, 0).getTime();
const ROLL = 4;
const TODAY = dayOf(NOW, ROLL);
const ALL_NORMAL = [1, 1, 1, 1, 1, 1, 1];
// A draw of exactly 0 always takes the first candidate, here and in
// Anki's WeightedIndex, so the sweep starts just above it.
const RANDS = [0.001, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 0.999];

/** Snapshot with the given per-offset counts; everything else empty. */
function snapshot(counts: Record<number, number>, siblingDays?: number[]): LoadBalancerSnapshot {
  const all = new Array(LOAD_BALANCE_DAYS).fill(0);
  for (const [offset, n] of Object.entries(counts)) all[Number(offset)] = n;
  return { counts: all, siblingDays };
}

/** Counts of `n` on every day in [lower, upper] except the listed offsets. */
function heavy(lower: number, upper: number, n: number, except: number[] = []): Record<number, number> {
  const counts: Record<number, number> = {};
  for (let ivl = lower; ivl <= upper; ivl++) if (!except.includes(ivl)) counts[ivl] = n;
  return counts;
}

describe('balancedIvl weighting (#176)', () => {
  it('respects the constrained fuzz bounds', () => {
    // Interval 30 fuzzes within [27, 33]; every pick stays inside.
    expect(constrainedFuzzBounds(30, 1, 36500)).toEqual([27, 33]);
    const snap = snapshot(heavy(0, 98, 5));
    for (const rand of RANDS) {
      const ivl = balancedIvl(30, 1, 36500, rand, snap, ALL_NORMAL, TODAY, ROLL)!;
      expect(ivl).toBeGreaterThanOrEqual(27);
      expect(ivl).toBeLessThanOrEqual(33);
    }
    // Minimum and maximum still bind.
    const snap2 = snapshot(heavy(0, 98, 5));
    for (const rand of RANDS) {
      expect(balancedIvl(30, 31, 36500, rand, snap2, ALL_NORMAL, TODAY, ROLL)).toBeGreaterThanOrEqual(31);
      expect(balancedIvl(30, 1, 29, rand, snap2, ALL_NORMAL, TODAY, ROLL)).toBeLessThanOrEqual(29);
    }
  });

  it('prefers the emptier day', () => {
    // Only day 33 is empty; its flat weight of 1 dwarfs the loaded days.
    const snap = snapshot(heavy(27, 33, 100, [33]));
    for (const rand of RANDS) expect(balancedIvl(30, 1, 36500, rand, snap, ALL_NORMAL, TODAY, ROLL)).toBe(33);
    // Among loaded days, the least loaded wins.
    const snap2 = snapshot({ ...heavy(27, 33, 100), 27: 1 });
    for (const rand of RANDS) expect(balancedIvl(30, 1, 36500, rand, snap2, ALL_NORMAL, TODAY, ROLL)).toBe(27);
  });

  it('biases earlier at equal load via the interval factor', () => {
    // Equal counts: weight is proportional to 1/ivl^3, so the median
    // draw lands on 29 where the uniform draw lands on 30.
    const snap = snapshot(heavy(27, 33, 10));
    expect(balancedIvl(30, 1, 36500, 0.5, snap, ALL_NORMAL, TODAY, ROLL)).toBe(29);
    expect(constrainedIvl(30, 1, 36500, true, 0.5)).toBe(30);
  });

  it('declines past 90 days, past a 90-day minimum, and for an empty preset', () => {
    const snap = snapshot(heavy(0, 98, 100));
    expect(balancedIvl(91, 1, 36500, 0.5, snap, ALL_NORMAL, TODAY, ROLL)).toBeNull();
    expect(balancedIvl(90.9, 1, 36500, 0.5, snap, ALL_NORMAL, TODAY, ROLL)).not.toBeNull();
    expect(balancedIvl(30, 91, 36500, 0.5, snap, ALL_NORMAL, TODAY, ROLL)).toBeNull();
    expect(balancedIvl(30, 1, 36500, 0.5, snapshot({}), ALL_NORMAL, TODAY, ROLL)).toBeNull();
  });

  it('matches the uniform draw when no candidate day has cards due', () => {
    // Preset has cards due, but none inside the fuzz range: all weights
    // are the flat 1.0, so the pick is the uniform pick.
    const snap = snapshot({ 0: 3, 60: 7 });
    for (const rand of RANDS) {
      expect(balancedIvl(30, 1, 36500, rand, snap, ALL_NORMAL, TODAY, ROLL)).toBe(
        constrainedIvl(30, 1, 36500, true, rand),
      );
    }
  });
});

describe('easy days (#176)', () => {
  // Interval 7 fuzzes within [5, 9]: Tue, Wed, Thu, Fri, Sat from a
  // Thursday today. Thursday is index 3, Monday first.
  const snap = () => snapshot(heavy(5, 9, 10));

  it('avoids minimum days', () => {
    const easyDays = [1, 1, 1, 0, 1, 1, 1];
    for (const rand of RANDS) {
      expect(balancedIvl(7, 1, 36500, rand, snap(), easyDays, TODAY, ROLL)).not.toBe(7);
    }
  });

  it('still lands on an empty minimum day, as in Anki', () => {
    // A day with nothing due weighs a flat 1.0, modifiers included.
    const easyDays = [1, 1, 1, 0, 1, 1, 1];
    const empty = snapshot(heavy(5, 9, 100, [7]));
    for (const rand of RANDS) expect(balancedIvl(7, 1, 36500, rand, empty, easyDays, TODAY, ROLL)).toBe(7);
  });

  it('reduced days pass only while under the reduced threshold', () => {
    const easyDays = [1, 1, 1, 0.5, 1, 1, 1];
    // Thursday loaded well past half the other days' average: excluded.
    const loaded = snapshot({ ...heavy(5, 9, 10), 7: 100 });
    for (const rand of RANDS) {
      expect(balancedIvl(7, 1, 36500, rand, loaded, easyDays, TODAY, ROLL)).not.toBe(7);
    }
    // Thursday nearly empty against loaded neighbours: allowed, and its
    // low count makes it the pick.
    const light = snapshot({ ...heavy(5, 9, 100), 7: 1 });
    for (const rand of RANDS) expect(balancedIvl(7, 1, 36500, rand, light, easyDays, TODAY, ROLL)).toBe(7);
  });

  it('normalizes absent or malformed easy-day lists to all normal', () => {
    expect(easyDaysOf({})).toEqual(ALL_NORMAL);
    expect(easyDaysOf({ easyDays: [] })).toEqual(ALL_NORMAL);
    expect(easyDaysOf({ easyDays: [0, 0] })).toEqual(ALL_NORMAL);
    expect(easyDaysOf({ easyDays: [1, 1, 1, 1, 1, 0, 0] })).toEqual([1, 1, 1, 1, 1, 0, 0]);
  });
});

describe('sibling dispersion (#176)', () => {
  it('avoids the sibling day and discounts its neighbours', () => {
    const snap = snapshot(heavy(27, 33, 10), [30]);
    for (const rand of RANDS) {
      expect(balancedIvl(30, 1, 36500, rand, snap, ALL_NORMAL, TODAY, ROLL)).not.toBe(30);
    }
    // Median draw: modifiers 0.6/0.4/0.2/~0/0.2/0.4/0.6 over 27..33 put
    // the median on 28, where equal load without siblings gives 29.
    expect(balancedIvl(30, 1, 36500, 0.5, snap, ALL_NORMAL, TODAY, ROLL)).toBe(28);
    expect(balancedIvl(30, 1, 36500, 0.5, snapshot(heavy(27, 33, 10)), ALL_NORMAL, TODAY, ROLL)).toBe(29);
  });
});

function conf(patch: Partial<DeckConfig> = {}): DeckConfig {
  return { ...DEFAULT_CONFIG, id: 1, uid: 'test-config', rev: 1, v: 1, name: 'Default', mod: 0, ...patch };
}

function newCard(patch: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'test-card', rev: 1, v: 1, noteId: 1, deckId: 1, ord: 0,
    state: CardState.New, due: 1, ivl: 0, ease: 0, reps: 0, lapses: 0, step: 0,
    suspended: false, buried: 0, flag: 0, mod: 0, ...patch,
  };
}

describe('nextStates with a balancer snapshot (#176)', () => {
  const graduating = conf({ learnSteps: [], graduatingIvl: 30, easyIvl: 40 });
  const ctx = (patch: Partial<SchedContext> = {}): SchedContext => ({
    now: NOW, today: TODAY, rolloverHour: ROLL, conf: graduating, scheduler: 'sm2', fuzz: true, ...patch,
  });

  it('graduates onto the empty day instead of the uniform draw', () => {
    const snap = snapshot(heavy(27, 33, 100, [33]));
    expect(nextStates(newCard(), ctx({ loadBalancer: snap }))[3].card.ivl).toBe(33);
  });

  it('without a snapshot, or with fuzz off, the old behavior stands', () => {
    const rand = seededRandom('test-card', 0);
    expect(nextStates(newCard(), ctx())[3].card.ivl).toBe(constrainedIvl(30, 1, 36500, true, rand));
    const snap = snapshot(heavy(27, 33, 100, [33]));
    expect(nextStates(newCard(), ctx({ fuzz: false, loadBalancer: snap }))[3].card.ivl).toBe(30);
  });

  it('intervals past 90 days keep the uniform draw', () => {
    const long = conf({ learnSteps: [], graduatingIvl: 100, easyIvl: 120 });
    const snap = snapshot(heavy(0, 98, 100));
    const rand = seededRandom('test-card', 0);
    const out = nextStates(newCard(), ctx({ conf: long, loadBalancer: snap }))[3];
    expect(out.card.ivl).toBe(constrainedIvl(100, 1, 36500, true, rand));
  });
});

/**
 * A collection where graduating at 30 days fuzzes over [27, 33] and
 * every one of those days but 33 already carries six review cards.
 */
async function makeLoaded(persistence = new MemoryPersistence()) {
  const col = new Collection(persistence);
  col.clock = () => NOW;
  await col.load();
  col.saveSettings({ scheduler: 'sm2' });
  const deck = col.getOrCreateDeck('Loaded');
  col.saveConfig({ ...col.configFor(deck.id), learnSteps: [], graduatingIvl: 30, easyIvl: 40 });
  const notes = Array.from({ length: 40 }, (_, i) => col.addNote(NT_BASIC, [`q${i}`, `a${i}`], [], deck.id));
  const cards = notes.map((n) => col.cardsOfNote(n.id)[0]);
  col.bulk('load the fuzz range', (api) => {
    let i = 1;
    for (let offset = 27; offset <= 32; offset++) {
      for (let k = 0; k < 6; k++, i++) {
        api.putCard({ ...cards[i], state: CardState.Review, ivl: offset, ease: 2.5, due: col.today + offset });
      }
    }
  });
  await col.flush();
  return { col, deck, card: col.cards.get(cards[0].id)!, persistence };
}

describe('collection load balancer (#176)', () => {
  it('previews and answers onto the empty day, pinning the snapshot', async () => {
    const { col, card } = await makeLoaded();
    expect(col.previews(card)![3].card.ivl).toBe(33);
    await col.answer(card.id, 3, 1000);
    const answered = col.cards.get(card.id)!;
    expect(answered.ivl).toBe(33);
    expect(answered.due).toBe(col.today + 33);
    const event = [...col.events.values()].find((e) => e.cardUid === card.uid)!;
    expect(event.sched!.loadBalancer!.counts).toHaveLength(LOAD_BALANCE_DAYS);
    expect(event.sched!.loadBalancer!.counts[27]).toBe(6);
    expect(event.sched!.loadBalancer!.counts[33]).toBe(0);
    // Bury-reviews is off, so no sibling dispersion is pinned.
    expect(event.sched!.loadBalancer!.siblingDays).toBeUndefined();
  });

  it('disabled in settings: uniform draw, nothing pinned', async () => {
    const { col, card } = await makeLoaded();
    col.saveSettings({ loadBalancer: false });
    const rand = seededRandom(card.uid, 0);
    expect(col.previews(card)![3].card.ivl).toBe(constrainedIvl(30, 1, 36500, true, rand));
    await col.answer(card.id, 3, 1000);
    const event = [...col.events.values()].find((e) => e.cardUid === card.uid)!;
    expect(event.sched!.loadBalancer).toBeUndefined();
  });

  it('counts only the same preset, and sibling days only with bury-reviews', async () => {
    const { col, deck, card } = await makeLoaded();
    // A second preset with its own deck: its cards due on day 33 must
    // not load this preset's day 33.
    const other = col.getOrCreateDeck('Other');
    const preset = col.addConfig('Other preset', col.configFor(deck.id));
    col.setDeckConfig(other.id, preset.id);
    for (let i = 0; i < 10; i++) {
      const note = col.addNote(NT_BASIC, [`o${i}`, 'x'], [], other.id);
      const c = col.cardsOfNote(note.id)[0];
      col.bulk('other preset load', (api) =>
        api.putCard({ ...c, state: CardState.Review, ivl: 33, ease: 2.5, due: col.today + 33 }),
      );
    }
    expect(col.previews(card)![3].card.ivl).toBe(33);

    // With bury-reviews on, the note's own due days are pinned for
    // sibling dispersion (the new card's position is not a due day in
    // range, so the list is empty here).
    col.saveConfig({ ...col.configFor(deck.id), buryReview: true });
    await col.answer(card.id, 3, 1000);
    const event = [...col.events.values()].find((e) => e.cardUid === card.uid)!;
    expect(event.sched!.loadBalancer!.siblingDays).toEqual([]);
  });

  it('concurrent answers on two devices converge through replay', async () => {
    const a = await makeLoaded();
    // Second device from the same base rows, empty event log.
    const target = new MemoryPersistence();
    for (const store of ['cards', 'notes', 'notetypes', 'decks', 'configs'] as const) {
      const rows = a.persistence.data.get(store);
      if (rows) target.data.set(store, new Map([...rows].map(([k, v]) => [k, structuredClone(v)])));
    }
    const bCol = new Collection(target);
    bCol.clock = () => NOW;
    await bCol.load();
    bCol.saveSettings({ scheduler: 'sm2' });
    const bCard = bCol.cards.get(a.card.id)!;

    await a.col.answer(a.card.id, 3, 1000);
    await bCol.answer(bCard.id, 4, 1000);
    const aEvents = [...a.col.events.values()];
    const bEvents = [...bCol.events.values()];
    await a.col.applyReviewEvents(bEvents);
    await bCol.applyReviewEvents(aEvents);

    const fields = ['state', 'due', 'ivl', 'ease', 'reps', 'lapses', 'rev'] as const;
    for (const field of fields) {
      expect(bCol.cards.get(a.card.id)![field]).toBe(a.col.cards.get(a.card.id)![field]);
    }
  });
});
