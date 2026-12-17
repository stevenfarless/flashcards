import { describe, expect, it } from 'vitest';
import { type Card, CardState, type DeckConfig, type Revlog, RevlogType } from '../src/core/types';
import { DEFAULT_W, intervalFor, memoryFromSm2, nextMemoryState, normalizeWeights } from '../src/core/fsrs';
import {
  DEFAULT_CONFIG,
  dueElapsedDays,
  constrainedIvl,
  constrainedFuzzBounds,
  minimumReviewFuzzInterval,
  fsrsAllowShortTerm,
  fuzzRange,
  isLeech,
  LEGACY_SCHED_VERSIONS,
  memoryFromRevlog,
  nextStates,
  type SchedContext,
  SCHED_VERSIONS,
  stepOutcome,
  SUPPORTED_SCHED_VERSIONS,
  seededRandom,
} from '../src/core/scheduler';
import { dayOf, dayStart } from '../src/core/time';

const NOW = new Date(2026, 9, 29, 12, 0, 0).getTime();
const ROLL = 4;
const TODAY = dayOf(NOW, ROLL);

function conf(patch: Partial<DeckConfig> = {}): DeckConfig {
  return { ...DEFAULT_CONFIG, id: 1, uid: 'test-config', rev: 1, v: 1, name: 'Default', mod: 0, ...patch };
}

function ctx(patch: Partial<SchedContext> = {}): SchedContext {
  return { now: NOW, today: TODAY, rolloverHour: ROLL, conf: conf(), scheduler: 'sm2', fuzz: false, ...patch };
}

function newCard(patch: Partial<Card> = {}): Card {
  return {
    id: 1_700_000_000_000,
    uid: 'test-card',
    rev: 1,
    v: 1,
    noteId: 1,
    deckId: 1,
    ord: 0,
    state: CardState.New,
    due: 1,
    ivl: 0,
    ease: 0,
    reps: 0,
    lapses: 0,
    step: 0,
    suspended: false,
    buried: 0,
    flag: 0,
    mod: 0,
    ...patch,
  };
}

function reviewCard(ivl: number, ease = 2.5, daysSinceReview = ivl, patch: Partial<Card> = {}): Card {
  return newCard({
    state: CardState.Review,
    ivl,
    ease,
    reps: 5,
    due: TODAY - daysSinceReview + ivl,
    lastReview: dayStart(TODAY - daysSinceReview, ROLL) + 3_600_000,
    ...patch,
  });
}

function reviewLog(id: number, patch: Partial<Revlog> = {}): Revlog {
  return {
    id,
    eventId: `legacy-${id}`,
    v: 1,
    cardId: 1,
    ease: 3,
    ivl: 1,
    lastIvl: 1,
    factor: 2500,
    time: 0,
    type: RevlogType.Review,
    ...patch,
  };
}

describe('cross-device deterministic inputs', () => {
  it('produces identical fuzz for the same stable card UID despite different local numeric IDs', () => {
    const uid = 'b7a0a2d4-3c89-4f56-9b2d-3f8b4a6d7e10';
    const a = reviewCard(30, 2.5, 30, { id: 100, uid, reps: 12 });
    const b = reviewCard(30, 2.5, 30, { id: 9_999_999, uid, reps: 12 });
    const context = ctx({ scheduler: 'fsrs', fuzz: true, fuzzSeed: uid });
    expect(nextStates(a, context)[3].card.due).toBe(nextStates(b, context)[3].card.due);
    expect(seededRandom(uid, 12)).toBe(seededRandom(uid, 12));
  });

  it('orders same-time revlog rows by device and event identity, not local numeric IDs', () => {
    const first = reviewLog(900, { occurredAt: NOW, deviceId: 'device-a', eventId: 'event-a' });
    const second = reviewLog(2, { occurredAt: NOW, deviceId: 'device-b', eventId: 'event-b' });
    const a = memoryFromRevlog([first, second], DEFAULT_W, 0.9, TODAY, ROLL);
    const b = memoryFromRevlog([second, first], DEFAULT_W, 0.9, TODAY, ROLL);
    expect(a).toEqual(b);
  });
});

describe('scheduler versions', () => {
  it('replays both the current and legacy scheduler versions', () => {
    for (const version of [...Object.values(SCHED_VERSIONS), ...Object.values(LEGACY_SCHED_VERSIONS)]) {
      expect(SUPPORTED_SCHED_VERSIONS.has(version)).toBe(true);
    }
    expect(SCHED_VERSIONS.fsrs).not.toBe(LEGACY_SCHED_VERSIONS.fsrs);
    expect(SCHED_VERSIONS.sm2).not.toBe(LEGACY_SCHED_VERSIONS.sm2);
    expect(SCHED_VERSIONS).toEqual({ fsrs: 'fsrs-6/candidate-8', sm2: 'sm2/candidate-8' });
    expect(SUPPORTED_SCHED_VERSIONS.has('fsrs-6/candidate-7')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('sm2/candidate-7')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('fsrs-6/candidate-6')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('sm2/candidate-6')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('fsrs-6/candidate-5')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('sm2/candidate-5')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('fsrs-6/candidate-4')).toBe(true);
    expect(SUPPORTED_SCHED_VERSIONS.has('sm2/candidate-4')).toBe(true);
  });
});

describe('day numbers', () => {
  it('respects the rollover hour', () => {
    const before = new Date(2026, 9, 29, 3, 59).getTime();
    const after = new Date(2026, 9, 29, 4, 0).getTime();
    expect(dayOf(after, 4) - dayOf(before, 4)).toBe(1);
    expect(dayStart(dayOf(after, 4), 4)).toBe(after);
  });
});

describe('learning steps', () => {
  const steps = [1, 10];
  it('again goes back to the first step', () => {
    expect(stepOutcome(steps, 1, 1)).toEqual({ kind: 'step', step: 0, mins: 1 });
  });
  it('hard on the first step averages the first two steps', () => {
    expect(stepOutcome(steps, 0, 2)).toEqual({ kind: 'step', step: 0, mins: 5.5 });
  });
  it('hard with a single step is 1.5x, capped at one day more', () => {
    expect(stepOutcome([10], 0, 2)).toEqual({ kind: 'step', step: 0, mins: 15 });
    expect(stepOutcome([2880], 0, 2)).toEqual({ kind: 'step', step: 0, mins: 4320 });
  });
  it('hard on the first of multi-day steps rounds the average to whole days (#172)', () => {
    // Anki: maybe_round_in_days((s0 + s1) / 2). A 1.25-day average
    // rounds down to 1 day, a 2.5-day average up to 3 days; sub-day
    // averages (5.5 minutes above) are not rounded.
    expect(stepOutcome([720, 2880], 0, 2)).toEqual({ kind: 'step', step: 0, mins: 1440 });
    expect(stepOutcome([1440, 4320], 0, 2)).toEqual({ kind: 'step', step: 0, mins: 2880 });
    expect(stepOutcome([1440, 5760], 0, 2)).toEqual({ kind: 'step', step: 0, mins: 4320 });
  });
  it('hard on a later step repeats it', () => {
    expect(stepOutcome([1, 10, 60], 2, 2)).toEqual({ kind: 'step', step: 2, mins: 60 });
  });
  it('good advances, then graduates', () => {
    expect(stepOutcome(steps, 0, 3)).toEqual({ kind: 'step', step: 1, mins: 10 });
    expect(stepOutcome(steps, 1, 3)).toEqual({ kind: 'graduate', easy: false });
  });
  it('easy graduates immediately', () => {
    expect(stepOutcome(steps, 0, 4)).toEqual({ kind: 'graduate', easy: true });
  });
});

describe('SM-2', () => {
  it('new card: steps then graduating/easy intervals', () => {
    const s = nextStates(newCard(), ctx());
    expect(s[1].card.state).toBe(CardState.Learning);
    expect(s[1].secs).toBe(60);
    expect(s[1].card.due).toBe(NOW + 60_000);
    expect(s[2].secs).toBe(330);
    expect(s[3].secs).toBe(600);
    expect(s[3].card.step).toBe(1);
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(4);
    expect(s[4].card.due).toBe(TODAY + 4);
    expect(s[4].card.ease).toBe(2.5);
  });

  it('graduating from the last learning step', () => {
    const card = newCard({ state: CardState.Learning, step: 1, reps: 1, due: NOW, lastReview: NOW - 600_000 });
    const s = nextStates(card, ctx());
    expect(s[3].card.state).toBe(CardState.Review);
    expect(s[3].card.ivl).toBe(1);
    expect(s[3].card.due).toBe(TODAY + 1);
  });

  it('SM-2 learning Easy uses the easy interval, with no Good + 1 minimum (#172)', () => {
    // Anki only raises the Easy minimum under FSRS. With graduating
    // interval 10 and easy interval 4, Easy is about 4 days even when
    // Good graduates in the same pass; the old code forced at least 11.
    const card = newCard({ state: CardState.Learning, step: 1, reps: 1, due: NOW, lastReview: NOW - 600_000 });
    const config = conf({ graduatingIvl: 10, easyIvl: 4 });
    const s = nextStates(card, ctx({ conf: config }));
    expect(s[3].card.ivl).toBe(10);
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(4);
    const fuzzed = nextStates(card, ctx({ conf: config, fuzz: true, fuzzSeed: 'sm2-easy-172' }));
    expect(fuzzed[4].card.ivl).toBeGreaterThanOrEqual(3);
    expect(fuzzed[4].card.ivl).toBeLessThanOrEqual(5);
    // From an early step (Good does not graduate) Easy is still 4.
    expect(nextStates(newCard(), ctx({ conf: config }))[4].card.ivl).toBe(4);
  });

  it('truncates fractional learning minutes to whole seconds', () => {
    const s = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [1.001] }) }));
    expect(s[1].secs).toBe(60);
    expect(s[1].card.due).toBe(NOW + 60_000);
  });

  it('adds deterministic learning fuzz to due timestamps while keeping labels and revlogs unfuzzed', () => {
    const short = nextStates(newCard(), ctx({ fuzz: true, fuzzSeed: 'learning-seed' }))[1];
    const repeated = nextStates(newCard(), ctx({ fuzz: true, fuzzSeed: 'learning-seed' }))[1];
    expect(short.secs).toBe(60);
    expect(short.revlogIvl).toBe(-60);
    expect(short.secs).toBe(repeated.secs);
    expect(short.card.due).toBeGreaterThan(NOW + 60_000);
    expect(short.card.due).toBeLessThan(NOW + 75_000);
    expect(short.card.due).toBe(repeated.card.due);

    const capped = nextStates(
      newCard(),
      ctx({ fuzz: true, fuzzSeed: 'learning-cap', conf: conf({ learnSteps: [40] }) }),
    )[1];
    expect(capped.secs).toBe(2400);
    expect(capped.revlogIvl).toBe(-2400);
    expect(capped.card.due).toBeGreaterThan(NOW + 2_400_000);
    expect(capped.card.due).toBeLessThan(NOW + 2_700_000);
  });

  it('converts learning intervals that cross the next rollover into day-based intervals', () => {
    const s = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [1000] }) }));
    expect(s[1].card.due).toBe(dayStart(TODAY + 1, ROLL));
    expect(s[1].revlogIvl).toBe(1);
    expect(s[1].secs).toBe(86_400);
  });

  it('keeps an intraday interval when fuzz alone carries its due timestamp past rollover', () => {
    // Anki converts the scheduled interval before fuzz. The nine-minute
    // interval fits before rollover, even when fuzz moves its due timestamp
    // slightly past the barrier.
    const now = dayStart(TODAY + 1, ROLL) - 600_000;
    const base = { now, conf: conf({ learnSteps: [9] }) };
    expect(seededRandom('rollover-fuzz', 0)).toBeGreaterThan(0.45);
    const crossed = nextStates(newCard(), ctx({ ...base, fuzz: true, fuzzSeed: 'rollover-fuzz' }))[1];
    expect(crossed.card.due).toBeGreaterThan(dayStart(TODAY + 1, ROLL));
    expect(crossed.card.due).toBeLessThan(dayStart(TODAY + 1, ROLL) + 300_000);
    expect(crossed.revlogIvl).toBe(-540);
    expect(crossed.secs).toBe(540);

    // A smaller fuzz draw stays intraday; both paths record the same raw interval.
    expect(seededRandom('fuzz-rollover', 0)).toBeLessThan(0.1);
    const stayed = nextStates(newCard(), ctx({ ...base, fuzz: true, fuzzSeed: 'fuzz-rollover' }))[1];
    expect(stayed.card.due).toBeGreaterThan(now + 540_000);
    expect(stayed.card.due).toBeLessThan(dayStart(TODAY + 1, ROLL));
    expect(stayed.revlogIvl).toBe(-540);
    expect(stayed.secs).toBe(540);
    const unfuzzed = nextStates(newCard(), ctx(base))[1];
    expect(unfuzzed.card.due).toBe(now + 540_000);
    expect(unfuzzed.revlogIvl).toBe(-540);
    expect(unfuzzed.secs).toBe(540);
  });

  it('interday learning steps are due at the start of a day', () => {
    const s = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [1440, 4320] }) }));
    expect(s[1].card.due).toBe(dayStart(TODAY + 1, ROLL));
    expect(s[3].card.due).toBe(dayStart(TODAY + 3, ROLL));
  });

  it('records the current learning and relearning step as lastIvl', () => {
    const learning = nextStates(
      newCard({ state: CardState.Learning, step: 1, due: NOW, lastReview: NOW - 600_000 }),
      ctx({ conf: conf({ learnSteps: [1, 10] }) }),
    );
    expect(learning[1].lastIvl).toBe(-600);

    const relearning = nextStates(
      reviewCard(20, 2.5, 0, {
        state: CardState.Relearning,
        step: 0,
        due: NOW,
        lastReview: NOW - 600_000,
      }),
      ctx({ conf: conf({ relearnSteps: [10] }) }),
    );
    expect(relearning[1].lastIvl).toBe(-600);

    expect(nextStates(reviewCard(20), ctx())[1].lastIvl).toBe(20);
    expect(nextStates(newCard(), ctx())[1].lastIvl).toBe(0);
  });

  it('records a learning step that crosses rollover as a day-based lastIvl', () => {
    const learning = nextStates(
      newCard({ state: CardState.Learning, step: 0, due: NOW, lastReview: NOW - 60_000 }),
      ctx({ conf: conf({ learnSteps: [1000] }) }),
    );
    expect(learning[1].lastIvl).toBe(1);
  });

  it('records the current step, not the prior Hard delay, as lastIvl', () => {
    // Anki reconstructs the current learning state from the configured
    // step for the remaining steps (answering/current.rs
    // current_delay_secs), so the 330-second first-step Hard delay is the
    // Hard answer's revlog interval but not the next answer's lastIvl.
    const hard = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [1, 10] }) }))[2];
    expect(hard.revlogIvl).toBe(-330);
    expect(hard.card.state).toBe(CardState.Learning);
    expect(hard.card.step).toBe(0);
    const next = nextStates(
      { ...hard.card, due: NOW, lastReview: NOW - 330_000 },
      ctx({ conf: conf({ learnSteps: [1, 10] }) }),
    );
    expect(next[1].lastIvl).toBe(-60);

    // Single relearn step: Hard schedules 900 seconds, the next answer
    // records the step's 600 seconds.
    const relearnHard = nextStates(
      reviewCard(20, 2.5, 0, { state: CardState.Relearning, step: 0, due: NOW, lastReview: NOW - 600_000 }),
      ctx({ conf: conf({ relearnSteps: [10] }) }),
    )[2];
    expect(relearnHard.revlogIvl).toBe(-900);
    expect(relearnHard.card.step).toBe(0);
    const relearnNext = nextStates(
      { ...relearnHard.card, due: NOW, lastReview: NOW - 900_000 },
      ctx({ conf: conf({ relearnSteps: [10] }) }),
    );
    expect(relearnNext[1].lastIvl).toBe(-600);
  });

  it('records 0 as lastIvl for FSRS short-term learning with empty steps', () => {
    // With no configured steps, Anki's current_delay_secs yields 0, so the
    // FSRS short-term delay is not the next answer's lastIvl.
    const again = nextStates(
      newCard(),
      ctx({ scheduler: 'fsrs', conf: conf({ learnSteps: [] }) }),
    )[1];
    expect(again.card.state).toBe(CardState.Learning);
    expect(again.revlogIvl).toBeLessThan(0);
    const next = nextStates(
      { ...again.card, due: NOW, lastReview: NOW - again.secs * 1000 },
      ctx({ scheduler: 'fsrs', conf: conf({ learnSteps: [] }) }),
    );
    expect(next[1].lastIvl).toBe(0);
  });

  it('clamps an out-of-range step index when recording lastIvl', () => {
    const learning = nextStates(
      newCard({ state: CardState.Learning, step: 5, due: NOW, lastReview: NOW - 600_000 }),
      ctx({ conf: conf({ learnSteps: [1, 10] }) }),
    );
    expect(learning[1].lastIvl).toBe(-600);
    const negative = nextStates(
      newCard({ state: CardState.Learning, step: -1, due: NOW, lastReview: NOW - 60_000 }),
      ctx({ conf: conf({ learnSteps: [1, 10] }) }),
    );
    expect(negative[1].lastIvl).toBe(-60);
  });

  it('review intervals follow Anki v3 formulas', () => {
    const s = nextStates(reviewCard(10, 2.5), ctx());
    expect(s[2].card.ivl).toBe(12); // 10 * 1.2
    expect(s[3].card.ivl).toBe(25); // 10 * 2.5
    expect(s[4].card.ivl).toBe(33); // 10 * 2.5 * 1.3 = 32.5 -> 33
    expect(s[2].card.ease).toBeCloseTo(2.35);
    expect(s[3].card.ease).toBeCloseTo(2.5);
    expect(s[4].card.ease).toBeCloseTo(2.65);
  });

  it('uses separate early-review formulas and records early reviews as filtered', () => {
    // Gathered into a rescheduling filtered deck five days before its
    // due day: due-based elapsed is 5 against a 10-day interval (#174).
    const gathered = reviewCard(10, 2.5, 5, { odid: 2, odue: TODAY + 5, due: -100000 });
    const s = nextStates(gathered, ctx());
    expect(s[2].card.ivl).toBe(6);
    expect(s[3].card.ivl).toBe(13);
    expect(s[4].card.ivl).toBe(14);
    expect(s[1].revlogType).toBe(RevlogType.Filtered);
    expect(s[2].revlogType).toBe(RevlogType.Filtered);
    expect(s[3].revlogType).toBe(RevlogType.Filtered);
    expect(s[4].revlogType).toBe(RevlogType.Filtered);
  });

  it('overdue days count half for good and fully for easy', () => {
    const s = nextStates(reviewCard(10, 2.5, 14), ctx());
    expect(s[3].card.ivl).toBe(30); // (10 + 4/2) * 2.5
    expect(s[4].card.ivl).toBe(46); // (10 + 4) * 2.5 * 1.3 = 45.5
  });

  it('a normal-deck review is never early, even before its due day (#174)', () => {
    // Same card as the early case but in its home deck, due in five
    // days after a due-date edit: Anki caps due at today, so elapsed
    // is the full interval and the ordinary formulas apply.
    const s = nextStates(reviewCard(10, 2.5, 5), ctx());
    expect(s[2].card.ivl).toBe(12);
    expect(s[3].card.ivl).toBe(25);
    expect(s[4].card.ivl).toBe(33);
    for (const g of [1, 2, 3, 4] as const) expect(s[g].revlogType).toBe(RevlogType.Review);
  });

  it('SM-2 late formulas follow the due date, not the last review (#174)', () => {
    // Reviewed five days ago but due four days ago (due date moved
    // earlier): due-based elapsed is 14, so four days late count.
    const card = reviewCard(10, 2.5, 5, { due: TODAY - 4 });
    const s = nextStates(card, ctx());
    expect(s[3].card.ivl).toBe(30); // (10 + 4/2) * 2.5
    expect(s[4].card.ivl).toBe(46); // (10 + 4) * 2.5 * 1.3 = 45.5
    expect(s[3].revlogType).toBe(RevlogType.Review);
  });

  it('a filtered early review stays early however long since the last review (#174)', () => {
    // Last reviewed 30 days ago, but gathered into a filtered deck
    // five days before its due day: still the early formulas.
    const gathered = reviewCard(10, 2.5, 30, { odid: 2, odue: TODAY + 5, due: -100000 });
    const s = nextStates(gathered, ctx());
    expect(s[2].card.ivl).toBe(6);
    expect(s[3].card.ivl).toBe(13);
    expect(s[4].card.ivl).toBe(14);
    expect(s[3].revlogType).toBe(RevlogType.Filtered);
  });

  it('dueElapsedDays caps normal decks, keeps filtered dues, and floors at 0 (#174)', () => {
    expect(dueElapsedDays(reviewCard(10, 2.5, 5), TODAY)).toBe(10); // due TODAY+5, capped
    expect(dueElapsedDays(reviewCard(10, 2.5, 14), TODAY)).toBe(14); // due TODAY-4
    expect(dueElapsedDays(reviewCard(10, 2.5, 5, { odid: 2, odue: TODAY + 5, due: -100000 }), TODAY)).toBe(5);
    expect(dueElapsedDays(reviewCard(10, 2.5, 5, { odid: 2, odue: TODAY + 20, due: -100000 }), TODAY)).toBe(0);
    expect(dueElapsedDays(newCard(), TODAY)).toBe(0);
  });

  it('a pinned dueElapsedDays wins over the card due date (#174)', () => {
    // Replay under concurrency: the pinned originating value decides
    // the branch even when the replayed card is due today.
    const s = nextStates(reviewCard(10, 2.5, 10), ctx({ dueElapsedDays: 5 }));
    expect(s[3].card.ivl).toBe(13);
    expect(s[3].revlogType).toBe(RevlogType.Filtered);
  });

  it('FSRS memory still uses last-review elapsed, not due-based elapsed (#174)', () => {
    const card = reviewCard(10, 2.5, 5, { stability: 10, difficulty: 5 });
    const s = nextStates(card, ctx({ scheduler: 'fsrs' }));
    const expected = nextMemoryState(DEFAULT_W, { stability: 10, difficulty: 5 }, 5, 3);
    expect(s[3].card.stability).toBeCloseTo(expected.stability, 6);
    expect(s[3].card.difficulty).toBeCloseTo(expected.difficulty, 6);
    // Normal deck, due in five days: not early, so no Filtered kind.
    expect(s[3].revlogType).toBe(RevlogType.Review);
  });

  it('hard >= ivl+1, good > hard, easy > good for tiny intervals', () => {
    const s = nextStates(reviewCard(1, 1.3), ctx());
    expect(s[2].card.ivl).toBe(2);
    expect(s[3].card.ivl).toBe(3);
    expect(s[4].card.ivl).toBe(4);
  });

  it('lapse: relearning, ease penalty, new interval', () => {
    const s = nextStates(reviewCard(20, 2.5), ctx({ conf: conf({ lapseMult: 0.5 }) }));
    const again = s[1].card;
    expect(again.state).toBe(CardState.Relearning);
    expect(again.lapses).toBe(1);
    expect(again.ease).toBeCloseTo(2.3);
    expect(again.ivl).toBe(10);
    expect(again.due).toBe(NOW + 10 * 60_000);
    // finishing relearning returns to review with the lapse interval
    const back = nextStates({ ...again }, ctx({ now: NOW + 600_000 }))[3].card;
    expect(back.state).toBe(CardState.Review);
    expect(back.ivl).toBe(10);
    expect(back.lapses).toBe(1);
  });

  it('recomputes the stored review interval on Again while relearning (#173)', () => {
    const c = conf({ lapseMult: 0.5, relearnSteps: [10] });
    const lapsed = nextStates(reviewCard(20, 2.5, 20), ctx({ conf: c }))[1].card;
    expect(lapsed.state).toBe(CardState.Relearning);
    expect(lapsed.ivl).toBe(10);
    // A second Again re-lapses from the stored interval instead of leaving it
    // stale. Lapses and ease stay unchanged, as in Anki's relearn state.
    const again = nextStates(lapsed, ctx({ now: NOW + 600_000, conf: c }))[1].card;
    expect(again.state).toBe(CardState.Relearning);
    expect(again.step).toBe(0);
    expect(again.ivl).toBe(5);
    expect(again.lapses).toBe(1);
    expect(again.ease).toBeCloseTo(lapsed.ease, 6);
    // Graduating afterwards returns the re-lapsed interval, not the stale 10.
    const good = nextStates(again, ctx({ now: NOW + 1_200_000, conf: c }))[3].card;
    expect(good.state).toBe(CardState.Review);
    expect(good.ivl).toBe(5);
  });

  it('re-lapses on Again while relearning with no relearn steps (#173)', () => {
    const c = conf({ lapseMult: 0.5, relearnSteps: [10] });
    const lapsed = nextStates(reviewCard(20, 2.5, 20), ctx({ conf: c }))[1].card;
    expect(lapsed.ivl).toBe(10);
    // Steps emptied after the lapse: Again graduates straight to review
    // at the re-lapsed interval, not the stale stored one.
    const noSteps = conf({ lapseMult: 0.5, relearnSteps: [] });
    const again = nextStates(lapsed, ctx({ now: NOW + 600_000, conf: noSteps }))[1].card;
    expect(again.state).toBe(CardState.Review);
    expect(again.ivl).toBe(5);
    expect(again.lapses).toBe(1);
  });

  it('applies lapse fuzz and maximum interval constraints', () => {
    const s = nextStates(
      reviewCard(20, 2.5, 20),
      ctx({ fuzz: true, fuzzSeed: 'lapse-seed', conf: conf({ lapseMult: 0.5, minIvl: 5, maxIvl: 10 }) }),
    );
    expect(s[1].card.ivl).toBeGreaterThanOrEqual(8);
    expect(s[1].card.ivl).toBeLessThanOrEqual(10);
  });

  it('lapse without relearning steps stays in review', () => {
    const s = nextStates(reviewCard(20), ctx({ conf: conf({ relearnSteps: [] }) }));
    expect(s[1].card.state).toBe(CardState.Review);
    expect(s[1].card.due).toBe(TODAY + 1);
  });

  it('empty learn steps graduate in SM-2, with no short-term learning', () => {
    const s = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [] }) }));
    expect(s[1].card.state).toBe(CardState.Review);
    expect(s[1].card.ivl).toBe(1);
    expect(s[1].card.due).toBe(TODAY + 1);
  });

  it('respects the maximum interval', () => {
    const s = nextStates(reviewCard(300), ctx({ conf: conf({ maxIvl: 365 }) }));
    expect(s[4].card.ivl).toBe(365);
  });

  it('SM-2 answers maintain no FSRS memory state (#182)', () => {
    // Anki stores memory_state as None under SM-2, in every state: a
    // stored state from an earlier FSRS period is dropped, not updated.
    const review = nextStates(reviewCard(10, 2.5, 10, { stability: 10, difficulty: 5 }), ctx());
    const learning = nextStates(
      newCard({ state: CardState.Learning, step: 1, reps: 1, stability: 2.3, difficulty: 5, lastReview: NOW - 600_000 }),
      ctx(),
    );
    const fresh = nextStates(newCard(), ctx());
    const relearning = nextStates(
      newCard({ state: CardState.Relearning, step: 0, ivl: 10, ease: 2.3, reps: 6, lapses: 1, stability: 3, difficulty: 6, lastReview: NOW - 600_000 }),
      ctx(),
    );
    for (const s of [review, learning, fresh, relearning]) {
      for (const g of [1, 2, 3, 4] as const) {
        expect(s[g].card.stability).toBeUndefined();
        expect(s[g].card.difficulty).toBeUndefined();
        expect('stability' in s[g].card).toBe(false);
        expect('difficulty' in s[g].card).toBe(false);
      }
    }
  });

  it('switching to FSRS after SM-2 reconstructs memory instead of preferring a stale state (#182)', () => {
    // Study under SM-2 with a stale FSRS state on the card: the answer
    // drops it, so the first FSRS answer derives memory from the SM-2
    // interval/ease fallback, as Anki does with memory_state None.
    const studied = nextStates(reviewCard(10, 2.5, 10, { stability: 100, difficulty: 5 }), ctx())[3].card;
    expect(studied.ivl).toBe(25);
    const fsrs = nextStates(studied, ctx({ scheduler: 'fsrs' }))[3].card;
    const reconstructed = memoryFromSm2(DEFAULT_W, 25, 2.5, 0.9);
    const expected = nextMemoryState(DEFAULT_W, reconstructed, 0, 3);
    expect(fsrs.stability).toBeCloseTo(expected.stability, 6);
    expect(fsrs.difficulty).toBeCloseTo(expected.difficulty, 6);
    const stale = nextMemoryState(DEFAULT_W, { stability: 100, difficulty: 5 }, 0, 3);
    expect(Math.abs(fsrs.stability! - stale.stability)).toBeGreaterThan(10);
  });

  it('learning graduation resets lapses, relearning graduation keeps them (#182)', () => {
    const learning = newCard({ state: CardState.Learning, step: 1, reps: 3, lapses: 3, lastReview: NOW - 600_000 });
    expect(nextStates(learning, ctx())[3].card.lapses).toBe(0);
    expect(nextStates(learning, ctx())[4].card.lapses).toBe(0);
    expect(nextStates(learning, ctx({ scheduler: 'fsrs' }))[3].card.lapses).toBe(0);
    // Still in learning (Again/Hard step outcomes) lapses are untouched.
    expect(nextStates(learning, ctx())[1].card.lapses).toBe(3);
    const relearning = newCard({ state: CardState.Relearning, step: 0, ivl: 10, ease: 2.3, reps: 6, lapses: 2, lastReview: NOW - 600_000 });
    expect(nextStates(relearning, ctx())[3].card.lapses).toBe(2);
    expect(nextStates(relearning, ctx())[4].card.lapses).toBe(2);
  });

  it('ease floor applies only to Again/Hard, and stored ease is quantized to thousandths (#182)', () => {
    // A stored ease below 1.3 (only reachable via import/manual data):
    // Good preserves it exactly, Easy adds 0.15 with no floor.
    const low = nextStates(reviewCard(10, 1.2), ctx());
    expect(low[1].card.ease).toBe(1.3);
    expect(low[2].card.ease).toBe(1.3);
    expect(low[3].card.ease).toBe(1.2);
    expect(low[4].card.ease).toBe(1.35);
    // Quantization: no float drift in stored ease.
    const s = nextStates(reviewCard(10, 2.5), ctx());
    expect(s[2].card.ease).toBe(2.35);
    expect(s[3].card.ease).toBe(2.5);
    expect(s[4].card.ease).toBe(2.65);
    expect(nextStates(reviewCard(10, 2.5004), ctx())[3].card.ease).toBe(2.5);
    const graduated = nextStates(newCard(), ctx({ conf: conf({ learnSteps: [], startingEase: 2.5004 }) }))[3].card;
    expect(graduated.ease).toBe(2.5);
  });

  it('non-early SM-2 intervals base on max(ivl, 1) (#182)', () => {
    const s = nextStates(reviewCard(0, 2.5, 0), ctx());
    expect(s[2].card.ivl).toBe(1); // round(1 * 1.2)
    expect(s[3].card.ivl).toBe(3); // round(1 * 2.5)
    expect(s[4].card.ivl).toBe(4); // above Good; raw 1 * 2.5 * 1.3 = 3.25
  });

  it('relearning Easy is ivl + 1, not max(1, ivl) + 1 (#182)', () => {
    const zero = newCard({ state: CardState.Relearning, step: 0, ivl: 0, ease: 2.3, reps: 6, lapses: 1, lastReview: NOW - 600_000 });
    expect(nextStates(zero, ctx())[4].card.ivl).toBe(1);
    expect(nextStates(zero, ctx())[3].card.ivl).toBe(1);
    const ten = { ...zero, ivl: 10 };
    expect(nextStates(ten, ctx())[4].card.ivl).toBe(11);
    expect(nextStates(ten, ctx())[3].card.ivl).toBe(10);
  });
});

describe('FSRS', () => {
  const fctx = (patch: Partial<SchedContext> = {}) => ctx({ scheduler: 'fsrs', ...patch });

  it('first rating sets the initial memory state', () => {
    const s = nextStates(newCard(), fctx());
    expect(s[3].card.stability).toBeCloseTo(2.3065, 4);
    expect(s[4].card.stability).toBeCloseTo(8.2956, 4);
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(8);
  });

  it('easy graduation is longer than good graduation', () => {
    const learning = newCard({ state: CardState.Learning, step: 1, reps: 1, stability: 2.3, difficulty: 5, lastReview: NOW - 600_000 });
    const s = nextStates(learning, fctx());
    expect(s[3].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBeGreaterThan(s[3].card.ivl);
  });

  it('FSRS Easy minimum is the fuzzed Good graduation interval + 1, even from an early step (#172)', () => {
    // w[16] = 1 removes the Easy stability bonus, so the raw Good and
    // Easy intervals are identical (~13.05 days at S=10, D=5, elapsed
    // 1) and the minimum is what separates them: pre-rounded Good is
    // 13, so Easy is at least 14. Good itself only advances a step in
    // the first two cases; Anki applies the minimum unconditionally.
    const params = [...DEFAULT_W];
    params[16] = 1;
    const yesterday = dayStart(TODAY - 1, ROLL) + 3_600_000;
    const learning = newCard({
      state: CardState.Learning, step: 0, reps: 1, stability: 10, difficulty: 5, lastReview: yesterday,
    });
    const s = nextStates(learning, fctx({ conf: conf({ learnSteps: [1, 10], fsrsParams: params }) }));
    expect(s[3].card.state).toBe(CardState.Learning);
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(14);

    const relearning = reviewCard(20, 2.5, 1, {
      state: CardState.Relearning, step: 0, reps: 1, stability: 10, difficulty: 5,
    });
    const r = nextStates(relearning, fctx({ conf: conf({ relearnSteps: [10, 1440], fsrsParams: params }) }));
    expect(r[3].card.state).toBe(CardState.Relearning);
    expect(r[4].card.state).toBe(CardState.Review);
    expect(r[4].card.ivl).toBe(14);

    // When Good does graduate, Easy is still exactly one day past it.
    const lastStep = newCard({
      state: CardState.Learning, step: 1, reps: 1, stability: 10, difficulty: 5, lastReview: yesterday,
    });
    const g = nextStates(lastStep, fctx({ conf: conf({ learnSteps: [1, 10], fsrsParams: params }) }));
    expect(g[3].card.ivl).toBe(13);
    expect(g[4].card.ivl).toBe(14);
  });

  it('pre-rounds FSRS (re)learning graduation intervals before fuzz (#172)', () => {
    // The issue's example: raw 3.37 with a fuzz draw in [0.5, 2/3)
    // fuzzes over [2, 5] and lands on 4 unrounded, but Anki rounds to
    // 3 first, fuzzing over [2, 4] and landing on 3. Initial
    // stabilities pin the raw Again/Hard/Good intervals to 3.37;
    // zero short-term weights make all three graduate with no steps.
    const params = [...DEFAULT_W];
    params[0] = 3.37;
    params[1] = 3.37;
    params[2] = 3.37;
    params[3] = 10;
    params[17] = 0;
    params[18] = 0;
    const rand = seededRandom('pre-round-172', 1);
    expect(rand).toBeGreaterThanOrEqual(0.5);
    expect(rand).toBeLessThan(2 / 3);
    expect(constrainedFuzzBounds(3, 1, 36500)).toEqual([2, 4]);
    expect(constrainedIvl(3.37, 1, 36500, true, rand)).toBe(4);
    const s = nextStates(
      newCard({ reps: 1 }),
      fctx({ conf: conf({ learnSteps: [], fsrsParams: params }), fuzz: true, fuzzSeed: 'pre-round-172' }),
    );
    for (const g of [1, 2, 3] as const) {
      expect(s[g].card.state).toBe(CardState.Review);
      expect(s[g].card.ivl).toBe(3);
    }
    expect(s[4].card.ivl).toBe(11);

    // Relearning graduation pre-rounds the same way: S=3, D=5,
    // elapsed 1 gives a raw Good interval of ~6.37 days. Rounded to
    // 6 it fuzzes over [4, 8]; unrounded over [5, 8]. A draw under
    // 0.2 separates them (4 versus 5).
    const relearnRand = seededRandom('pre-round-relearn', 1);
    expect(relearnRand).toBeLessThan(0.2);
    const mem = nextMemoryState(DEFAULT_W, { stability: 3, difficulty: 5 }, 1, 3);
    const rawGood = intervalFor(DEFAULT_W, mem.stability, 0.9);
    expect(rawGood).toBeCloseTo(6.37, 2);
    expect(constrainedIvl(rawGood, 1, 36500, true, relearnRand)).toBe(5);
    const relearning = reviewCard(6, 2.5, 1, {
      state: CardState.Relearning, step: 0, reps: 1, stability: 3, difficulty: 5,
    });
    const r = nextStates(
      relearning,
      fctx({ conf: conf({ relearnSteps: [10] }), fuzz: true, fuzzSeed: 'pre-round-relearn' }),
    );
    expect(r[3].card.state).toBe(CardState.Review);
    expect(r[3].card.ivl).toBe(4);

    // Review passing intervals are not pre-rounded on either side:
    // the same raw Good interval from a review card fuzzes unrounded.
    const review = reviewCard(3, 2.5, 1, { reps: 1, stability: 3, difficulty: 5 });
    const v = nextStates(review, fctx({ fuzz: true, fuzzSeed: 'pre-round-relearn' }));
    expect(v[3].card.ivl).toBe(5);
  });

  it('review intervals grow and keep hard <= good < easy', () => {
    const card = reviewCard(10, 2.5, 10, { stability: 10, difficulty: 5 });
    const s = nextStates(card, fctx());
    expect(s[2].card.ivl).toBeLessThanOrEqual(s[3].card.ivl);
    expect(s[3].card.ivl).toBeGreaterThan(10);
    expect(s[4].card.ivl).toBeGreaterThan(s[3].card.ivl);
    expect(s[1].card.stability!).toBeLessThan(10);
    expect(s[1].card.state).toBe(CardState.Relearning);
  });

  it('lower desired retention gives longer intervals', () => {
    const card = reviewCard(10, 2.5, 10, { stability: 10, difficulty: 5 });
    const hi = nextStates(card, fctx({ conf: conf({ desiredRetention: 0.95 }) }));
    const lo = nextStates(card, fctx({ conf: conf({ desiredRetention: 0.8 }) }));
    expect(lo[3].card.ivl).toBeGreaterThan(hi[3].card.ivl);
  });

  it('uses the raw FSRS Again interval instead of clamping it to the previous interval', () => {
    const card = reviewCard(1, 2.5, 1, { stability: 100, difficulty: 5 });
    const w = normalizeWeights(conf().fsrsParams);
    const memory = nextMemoryState(w, { stability: 100, difficulty: 5 }, 1, 1);
    const expected = Math.max(1, Math.round(intervalFor(w, memory.stability, 0.9)));
    const s = nextStates(card, fctx({ conf: conf({ relearnSteps: [10] }) }));
    expect(expected).toBeGreaterThan(card.ivl);
    expect(s[1].card.ivl).toBe(expected);
  });

  it('converts a short-term FSRS interval to a day-based interval when it crosses rollover', () => {
    const lateNow = new Date(2026, 9, 29, 23, 0, 0).getTime();
    const lateToday = dayOf(lateNow, ROLL);
    const s = nextStates(
      newCard(),
      fctx({ now: lateNow, today: lateToday, conf: conf({ learnSteps: [] }) }),
    );
    expect(s[1].card.state).toBe(CardState.Learning);
    expect(s[1].card.due).toBe(dayStart(lateToday + 1, ROLL));
    expect(s[1].revlogIvl).toBe(1);
  });

  it('derives memory from SM-2 data when switching schedulers', () => {
    const s = nextStates(reviewCard(30, 2.5), fctx());
    expect(s[3].card.stability).toBeGreaterThan(30);
    expect(s[3].card.difficulty).toBeGreaterThan(0);
  });

  it('derives SM-2 memory with historical retention, not desired retention', () => {
    // Review card with no FSRS state, ivl 100, ease 2.5, reviewed on time.
    // Historical retention 0.9 derives S = 100, D = 5.0036; had desired
    // retention 0.8 been used instead, S would be ~30 and D ~8.64. Anki's
    // `set_memory_state` passes the config's historical retention (default
    // 0.9); desired retention only drives the intervals that follow.
    const card = reviewCard(100, 2.5, 100);
    const s = nextStates(card, fctx({ conf: conf({ desiredRetention: 0.8, historicalRetention: 0.9 }) }));
    const expected = nextMemoryState(DEFAULT_W, memoryFromSm2(DEFAULT_W, 100, 2.5, 0.9), 100, 3);
    expect(s[3].card.stability).toBeCloseTo(expected.stability, 4);
    expect(s[3].card.difficulty).toBeCloseTo(expected.difficulty, 4);
    const wrong = nextMemoryState(DEFAULT_W, memoryFromSm2(DEFAULT_W, 100, 2.5, 0.8), 100, 3);
    expect(Math.abs(s[3].card.stability! - wrong.stability)).toBeGreaterThan(100);
    expect(Math.abs(s[3].card.difficulty! - wrong.difficulty)).toBeGreaterThan(1);
  });

  it('falls back to historical retention 0.9 when the config predates the field', () => {
    // Stored configs from before this change have no historicalRetention.
    const card = reviewCard(100, 2.5, 100);
    const s = nextStates(
      card,
      fctx({ conf: conf({ desiredRetention: 0.8, historicalRetention: undefined }) }),
    );
    const expected = nextMemoryState(DEFAULT_W, memoryFromSm2(DEFAULT_W, 100, 2.5, 0.9), 100, 3);
    expect(s[3].card.stability).toBeCloseTo(expected.stability, 4);
    expect(s[3].card.difficulty).toBeCloseTo(expected.difficulty, 4);
  });

  it('replays a truncated review history using Anki memory-state fixtures', () => {
    // fsrs/memory_state.rs: a 100-day SM-2 review seeds the state, then a
    // review 99 days later updates it to these FSRS-6 values.
    const logs = [
      reviewLog(NOW - 99 * 86_400_000, { ivl: 100 }),
      reviewLog(NOW, { ivl: 1 }),
    ];
    const state = memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL);
    expect(state?.stability).toBeCloseTo(248.9251, 3);
    expect(state?.difficulty).toBeCloseTo(4.9938006, 3);
  });

  it('recovers FSRS difficulty from the shifted revlog factor', () => {
    const state = memoryFromRevlog(
      [reviewLog(NOW, { ivl: 100, factor: 600 })],
      DEFAULT_W,
      0.9,
      TODAY,
      ROLL,
    );
    expect(state?.stability).toBeCloseTo(100, 4);
    expect(state?.difficulty).toBeCloseTo(5.5, 4);
  });

  it('uses replayed history when scheduling a migrated review card', () => {
    const logs = [
      reviewLog(NOW - 99 * 86_400_000, { ivl: 100 }),
      reviewLog(NOW, { ivl: 1 }),
    ];
    const previous = memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL)!;
    const expected = nextMemoryState(DEFAULT_W, previous, 0, 3);
    const card = reviewCard(100, 2.5, 0, { lastReview: NOW });
    const actual = nextStates(card, ctx({ scheduler: 'fsrs' }), logs)[3].card;
    expect(actual.stability).toBeCloseTo(expected.stability, 6);
    expect(actual.difficulty).toBeCloseTo(expected.difficulty, 6);
  });

  it('replays from the most recent learning sequence instead of older reviews', () => {
    const logs = [
      reviewLog(NOW - 30 * 86_400_000, { ivl: 30 }),
      reviewLog(NOW - 10 * 86_400_000, { type: RevlogType.Learn, ease: 1, ivl: -60 }),
      reviewLog(NOW, { ivl: 10 }),
    ];
    const initial = nextMemoryState(DEFAULT_W, null, 0, 1);
    const expected = nextMemoryState(DEFAULT_W, initial, 10, 3);
    const actual = memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL);
    expect(actual?.stability).toBeCloseTo(expected.stability, 6);
    expect(actual?.difficulty).toBeCloseTo(expected.difficulty, 6);
  });

  it('includes early-review Filtered rows in FSRS memory reconstruction', () => {
    const logs = [
      reviewLog(NOW - 30 * 86_400_000, { ivl: 30 }),
      reviewLog(NOW - 20 * 86_400_000, { ivl: 30, factor: 2500, type: RevlogType.Filtered }),
      reviewLog(NOW, { ivl: 20 }),
    ];
    const initial = memoryFromSm2(DEFAULT_W, 30, 2.5, 0.9);
    const afterEarlyReview = nextMemoryState(DEFAULT_W, initial, 10, 3);
    const expected = nextMemoryState(DEFAULT_W, afterEarlyReview, 20, 3);
    const actual = memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL);
    expect(actual?.stability).toBeCloseTo(expected.stability, 6);
    expect(actual?.difficulty).toBeCloseTo(expected.difficulty, 6);

    // A lone early review can also seed reconstruction when older history is absent.
    const onlyEarlyReview = memoryFromRevlog(
      [reviewLog(NOW, { ivl: 30, factor: 2500, type: RevlogType.Filtered })],
      DEFAULT_W,
      0.9,
      TODAY,
      ROLL,
    );
    const seeded = memoryFromSm2(DEFAULT_W, 30, 2.5, 0.9);
    expect(onlyEarlyReview?.stability).toBeCloseTo(seeded.stability, 6);
    expect(onlyEarlyReview?.difficulty).toBeCloseTo(seeded.difficulty, 6);
  });

  it('treats a reset as a history boundary and excludes manual and preview rows', () => {
    const logs = [
      reviewLog(NOW - 100 * 86_400_000, { ivl: 100 }),
      reviewLog(NOW - 50 * 86_400_000, { ease: 0, ivl: 0, factor: 0, type: RevlogType.Manual }),
      reviewLog(NOW - 20 * 86_400_000, { ease: 3, ivl: 20, factor: 0, type: RevlogType.Filtered }),
      reviewLog(NOW, { ivl: 30 }),
    ];
    const expected = memoryFromSm2(DEFAULT_W, 30, 2.5, 0.9);
    const actual = memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL);
    expect(actual?.stability).toBeCloseTo(expected.stability, 6);
    expect(actual?.difficulty).toBeCloseTo(expected.difficulty, 6);
    expect(
      memoryFromRevlog(
        [reviewLog(NOW, { ease: 3, factor: 0, type: RevlogType.Filtered })],
        DEFAULT_W,
        0.9,
        TODAY,
        ROLL,
      ),
    ).toBeNull();
  });

  it('does not use history before a reset when no post-reset review exists', () => {
    const logs = [
      reviewLog(NOW - 100 * 86_400_000, { ivl: 100 }),
      reviewLog(NOW, { ease: 0, ivl: 0, factor: 0, type: RevlogType.Manual }),
    ];
    expect(memoryFromRevlog(logs, DEFAULT_W, 0.9, TODAY, ROLL)).toBeNull();
  });

  it('recomputes the stored FSRS review interval on Again while relearning (#173)', () => {
    const fc = conf({ relearnSteps: [10] });
    const lapsed = nextStates(reviewCard(20, 2.5, 20, { stability: 10, difficulty: 5 }), fctx({ conf: fc }))[1].card;
    expect(lapsed.state).toBe(CardState.Relearning);
    const again = nextStates(lapsed, fctx({ now: NOW + 600_000, conf: fc }))[1].card;
    const w = normalizeWeights(fc.fsrsParams);
    const mem = nextMemoryState(w, { stability: lapsed.stability!, difficulty: lapsed.difficulty! }, 0, 1);
    expect(again.state).toBe(CardState.Relearning);
    expect(again.step).toBe(0);
    expect(again.ivl).toBe(Math.max(1, Math.round(intervalFor(w, mem.stability, fc.desiredRetention))));
    expect(again.stability).toBeCloseTo(mem.stability, 6);
    expect(again.lapses).toBe(1);
  });

  it('lapse with no relearn steps and a sub-day FSRS interval stays in relearning due in hours', () => {
    // S=1, D=5, elapsed 1d: FSRS Again stability ~0.317, interval ~0.317d.
    const card = reviewCard(1, 2.5, 1, { stability: 1, difficulty: 5 });
    const s = nextStates(card, fctx({ conf: conf({ relearnSteps: [] }) }));
    const again = s[1];
    expect(again.card.state).toBe(CardState.Relearning);
    expect(again.card.step).toBe(0);
    expect(again.card.ivl).toBe(1);
    expect(again.card.lapses).toBe(1);
    expect(again.secs).toBeGreaterThanOrEqual(27000);
    expect(again.secs).toBeLessThan(28000);
    expect(again.card.due).toBe(NOW + again.secs * 1000);
    expect(again.revlogIvl).toBe(-again.secs);
    expect(again.revlogType).toBe(RevlogType.Review);
  });

  it('new card again with empty learn steps stays in learning due in hours', () => {
    // Fresh card: FSRS Again stability w[0]=0.212, interval ~0.212d.
    const s = nextStates(newCard(), fctx({ conf: conf({ learnSteps: [] }) }));
    const again = s[1];
    expect(again.card.state).toBe(CardState.Learning);
    expect(again.card.step).toBe(0);
    expect(again.secs).toBeGreaterThanOrEqual(18000);
    expect(again.secs).toBeLessThan(19000);
    expect(again.card.due).toBe(NOW + again.secs * 1000);
    expect(again.revlogIvl).toBe(-again.secs);
    expect(again.revlogType).toBe(RevlogType.Learn);
    // Hard/Good/Easy intervals are >= 0.5d, so they graduate as before.
    expect(s[2].card.state).toBe(CardState.Review);
    expect(s[3].card.state).toBe(CardState.Review);
    expect(s[4].card.state).toBe(CardState.Review);
  });

  it('hard and good stay in short-term learning when their FSRS interval is under half a day', () => {
    // Learning card just failed (S=0.212), reviewed again the same day:
    // same-day Good stability ~0.247, interval ~0.247d; Hard stays ~0.212d.
    const card = newCard({
      state: CardState.Learning,
      step: 0,
      reps: 1,
      stability: 0.212,
      difficulty: 7.6,
      lastReview: NOW,
    });
    const s = nextStates(card, fctx({ conf: conf({ learnSteps: [] }) }));
    expect(s[2].card.state).toBe(CardState.Learning);
    expect(s[2].secs).toBeGreaterThanOrEqual(18000);
    expect(s[2].secs).toBeLessThan(19000);
    expect(s[3].card.state).toBe(CardState.Learning);
    expect(s[3].secs).toBeGreaterThanOrEqual(21000);
    expect(s[3].secs).toBeLessThan(22000);
    // Easy always graduates; its minimum is the fuzzed good interval + 1.
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(2);
  });

  it('hard and good stay in short-term relearning when their FSRS interval is under half a day', () => {
    // Relearning card (S=0.3), reviewed again the same day with no steps.
    const card = reviewCard(1, 2.5, 0, {
      state: CardState.Relearning,
      step: 0,
      stability: 0.3,
      difficulty: 5,
      lastReview: NOW,
    });
    const s = nextStates(card, fctx({ conf: conf({ relearnSteps: [] }) }));
    expect(s[1].card.state).toBe(CardState.Relearning);
    expect(s[1].secs).toBeGreaterThanOrEqual(9000);
    expect(s[1].secs).toBeLessThan(11000);
    expect(s[2].card.state).toBe(CardState.Relearning);
    expect(s[2].secs).toBeGreaterThanOrEqual(25000);
    expect(s[2].secs).toBeLessThan(27000);
    expect(s[3].card.state).toBe(CardState.Relearning);
    expect(s[3].secs).toBeGreaterThanOrEqual(29000);
    expect(s[3].secs).toBeLessThan(30000);
    expect(s[3].card.ivl).toBe(1);
    // Easy always graduates; its minimum is the fuzzed good interval + 1.
    expect(s[4].card.state).toBe(CardState.Review);
    expect(s[4].card.ivl).toBe(2);
  });

  it('intervals of half a day or more still graduate', () => {
    // Mature lapse: FSRS Again interval ~1.39d.
    const mature = reviewCard(10, 2.5, 10, { stability: 10, difficulty: 5 });
    const s = nextStates(mature, fctx({ conf: conf({ relearnSteps: [] }) }));
    expect(s[1].card.state).toBe(CardState.Review);
    expect(s[1].card.ivl).toBe(1);
    expect(s[1].card.due).toBe(TODAY + 1);
    // Fresh-card Good interval ~2.31d.
    const fresh = nextStates(newCard(), fctx({ conf: conf({ learnSteps: [] }) }));
    expect(fresh[3].card.state).toBe(CardState.Review);
    expect(fresh[3].card.ivl).toBe(2);
  });

  it('migrated FSRS-4.5 params do not use short-term scheduling', () => {
    // 17-weight FSRS-4.5 defaults migrate to w[17] = w[18] = 0.
    const w45 = [
      0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367,
      1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
    ];
    const card = reviewCard(1, 2.5, 1, { stability: 0.5, difficulty: 5 });
    const s = nextStates(card, fctx({ conf: conf({ relearnSteps: [], fsrsParams: w45 }) }));
    // The FSRS Again interval is ~0.34d (< 0.5), but short-term is off, so
    // the lapse graduates to a 1-day review as before.
    expect(s[1].card.state).toBe(CardState.Review);
    expect(s[1].card.ivl).toBe(1);
    expect(s[1].card.due).toBe(TODAY + 1);
    // Same card with default params stays in relearning due in hours.
    const d = nextStates(card, fctx({ conf: conf({ relearnSteps: [] }) }));
    expect(d[1].card.state).toBe(CardState.Relearning);
    expect(d[1].secs).toBeGreaterThanOrEqual(16000);
    expect(d[1].secs).toBeLessThan(17500);
  });
});

describe('fsrs short-term gate', () => {
  it('allows short-term with default params, blocks it for zero short-term weights', () => {
    expect(fsrsAllowShortTerm('fsrs', [])).toBe(true);
    expect(fsrsAllowShortTerm('fsrs', undefined)).toBe(true);
    expect(fsrsAllowShortTerm('sm2', [])).toBe(false);
    expect(fsrsAllowShortTerm('fsrs', [...DEFAULT_W])).toBe(true);
    const noShortTerm = [...DEFAULT_W];
    noShortTerm[17] = 0;
    noShortTerm[18] = 0;
    expect(fsrsAllowShortTerm('fsrs', noShortTerm)).toBe(false);
    const oneZero = [...DEFAULT_W];
    oneZero[18] = 0;
    expect(fsrsAllowShortTerm('fsrs', oneZero)).toBe(false);
    // FSRS-4.5 17-weight vectors have no short-term weights.
    expect(
      fsrsAllowShortTerm('fsrs', [
        0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367,
        1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
      ]),
    ).toBe(false);
  });
});

describe('fuzz', () => {
  it('matches Anki fuzz ranges', () => {
    expect(fuzzRange(1)).toEqual([1, 1]);
    expect(fuzzRange(10)).toEqual([8, 12]);
    expect(fuzzRange(100)).toEqual([93, 107]);
  });
  it('stays within the window and bounds', () => {
    for (let r = 0; r < 1; r += 0.05) {
      const v = constrainedIvl(100, 1, 36500, true, r);
      expect(v).toBeGreaterThanOrEqual(93);
      expect(v).toBeLessThanOrEqual(107);
    }
    expect(constrainedIvl(100, 120, 36500, true, 0)).toBe(120);
    expect(constrainedIvl(100, 1, 95, true, 0.99)).toBe(95);
  });
  it('uses Anki constrained bounds and preserves the previous FSRS interval when required', () => {
    expect(constrainedFuzzBounds(100, 1, 95)).toEqual([88, 95]);
    expect(constrainedIvl(1, 2, 100, false, 0.5)).toBe(2);
    expect(minimumReviewFuzzInterval(2.7269483, 4, 36500)).toBe(4);
    expect(minimumReviewFuzzInterval(2.7269483, 5, 36500)).toBe(0);
    expect(minimumReviewFuzzInterval(4.591988, 4, 36500)).toBe(5);
  });
  it('previews equal the actual outcome (deterministic seed)', () => {
    const card = reviewCard(40, 2.5);
    const a = nextStates(card, ctx({ fuzz: true }));
    const b = nextStates(card, ctx({ fuzz: true }));
    expect(a[3].card.ivl).toBe(b[3].card.ivl);
  });
});

describe('leeches', () => {
  it('triggers at the threshold and every half-threshold after', () => {
    expect(isLeech(7, 8)).toBe(false);
    expect(isLeech(8, 8)).toBe(true);
    expect(isLeech(10, 8)).toBe(false);
    expect(isLeech(12, 8)).toBe(true);
  });
});
