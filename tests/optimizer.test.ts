import { describe, expect, it } from 'vitest';
import { DEFAULT_W, W_BOUNDS, intervalFor, nextMemoryState, retrievability } from '../src/core/fsrs';
import type { MemoryState } from '../src/core/fsrs';
import { buildTrainingSet, evaluate, ignoreReviewsBeforeMs, optimize, trainingReviewCount } from '../src/core/optimizer';
import type { Revlog } from '../src/core/types';

const ROLLOVER = 4;
// Local noon of a day, so day arithmetic is independent of timezone and DST.
const noon = (day: number) => new Date(2024, 0, 1 + day, 12, 0, 0).getTime();

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function row(id: number, cardId: number, ease: 0 | 1 | 2 | 3 | 4, type: 0 | 1 | 2 | 3 | 4, ivl = 1): Revlog {
  return { id, cardId, ease, ivl, lastIvl: 0, factor: 0, time: 0, type, eventId: `test-event-${id}`, v: 1 };
}

const TRUE_W = DEFAULT_W.map((x, i) => {
  if (i < 4) return x * [1.6, 1.4, 1.2, 0.8][i];
  if (i === 20) return 0.3;
  if (i === 8) return 1.5;
  return x;
});

/** Simulates cards reviewed with intervals chosen from the true model's stability. */
function simulate(cards: number, reviewsPerCard: number, seed: number): Revlog[] {
  const rand = rng(seed);
  const out: Revlog[] = [];
  let seq = 0;
  for (let c = 1; c <= cards; c++) {
    let day = Math.floor(rand() * 30);
    let g = rand() < 0.15 ? 1 : rand() < 0.2 ? 2 : rand() < 0.8 ? 3 : 4;
    let state: MemoryState = nextMemoryState(TRUE_W, null, 0, g);
    out.push(row(noon(day) + seq++, c, g as 1, 0));
    // Occasional same-day relearn repeat after a lapse in the first session.
    if (g === 1) {
      g = 3;
      state = nextMemoryState(TRUE_W, state, 0, g);
      out.push(row(noon(day) + 3_600_000 + seq++, c, 3, 0));
    }
    for (let r = 0; r < reviewsPerCard; r++) {
      const target = intervalFor(TRUE_W, state.stability, 0.6 + rand() * 0.35);
      const dt = Math.max(1, Math.round(target));
      day += dt;
      const p = retrievability(TRUE_W, dt, state.stability);
      if (rand() < p) {
        const u = rand();
        g = u < 0.1 ? 2 : u < 0.85 ? 3 : 4;
      } else {
        g = 1;
      }
      state = nextMemoryState(TRUE_W, state, dt, g);
      out.push(row(noon(day) + seq++, c, g as 1, g === 1 ? 2 : 1, dt));
    }
  }
  return out;
}

describe('buildTrainingSet', () => {
  it('keeps same-day reviews, drops manual entries, and computes whole-day gaps', () => {
    const rows: Revlog[] = [
      row(noon(0), 1, 3, 0),
      row(noon(0) + 3_600_000, 1, 3, 0), // same day
      row(noon(0) + 5_000, 1, 0, 4), // manual set-due: ignored
      row(noon(3), 1, 4, 1),
      row(noon(10), 1, 1, 1),
    ];
    const [seq] = buildTrainingSet(rows, ROLLOVER);
    expect(seq.items).toEqual([
      { deltaT: 0, rating: 3 },
      { deltaT: 0, rating: 3 },
      { deltaT: 3, rating: 4 },
      { deltaT: 7, rating: 1 },
    ]);
  });

  it('honours the rollover hour when counting days', () => {
    const late = new Date(2024, 0, 1, 23, 0).getTime();
    const early = new Date(2024, 0, 2, 2, 0).getTime(); // before 4am: still "day 1"
    const next = new Date(2024, 0, 2, 5, 0).getTime();
    const [seq] = buildTrainingSet([row(late, 1, 3, 0), row(early, 1, 3, 1), row(next, 1, 3, 1)], ROLLOVER);
    expect(seq.items.map((i) => i.deltaT)).toEqual([0, 0, 1]);
  });

  it('only uses history after the last forget, and drops cards that do not start with a learn entry', () => {
    const rows: Revlog[] = [
      // card 1: reviewed, forgotten, then relearned from scratch
      row(noon(0), 1, 3, 0),
      row(noon(2), 1, 3, 1),
      row(noon(5), 1, 0, 4, 0), // forget
      row(noon(6), 1, 2, 0),
      row(noon(9), 1, 3, 1),
      // card 2: first remaining entry is a review (history imported without its learn entry)
      row(noon(0), 2, 3, 1),
      row(noon(4), 2, 3, 1),
      // card 3: single review, nothing to learn from
      row(noon(0), 3, 3, 0),
      // card 4: only same-day reviews never contribute
      row(noon(0), 4, 3, 0),
      row(noon(0) + 1000, 4, 3, 0),
    ];
    const sets = buildTrainingSet(rows, ROLLOVER);
    expect(sets.map((s) => s.cardId)).toEqual([1]);
    expect(sets[0].items).toEqual([
      { deltaT: 0, rating: 2 },
      { deltaT: 3, rating: 3 },
    ]);
  });
});

describe('ignore reviews before (#228)', () => {
  it('parses the cutoff date as local midnight and rejects malformed values', () => {
    expect(ignoreReviewsBeforeMs('2024-01-11')).toBe(new Date(2024, 0, 11).getTime());
    expect(ignoreReviewsBeforeMs(undefined)).toBeUndefined();
    expect(ignoreReviewsBeforeMs('')).toBeUndefined();
    expect(ignoreReviewsBeforeMs('11/01/2024')).toBeUndefined();
    expect(ignoreReviewsBeforeMs('2024-02-31')).toBeUndefined();
    // Untrusted JSON: an array must not coerce through the regex.
    expect(ignoreReviewsBeforeMs(['2024-01-11'] as unknown as string)).toBeUndefined();
  });

  it('a review exactly at cutoff midnight counts; one minute before does not', () => {
    const midnight = new Date(2024, 0, 11).getTime();
    const rows: Revlog[] = [
      row(noon(0), 1, 3, 0),
      row(midnight - 60_000, 1, 4, 1), // Jan 10, 23:59: ignored
      row(midnight, 1, 2, 1), // Jan 11, 00:00: kept, sequence start
      row(noon(25), 1, 3, 1),
    ];
    const [seq] = buildTrainingSet(rows, ROLLOVER, ignoreReviewsBeforeMs('2024-01-11'));
    // Midnight is before the 4am rollover, so it counts as Jan 10 for
    // day gaps: Jan 26 noon is 16 study days later.
    expect(seq.items).toEqual([
      { deltaT: 0, rating: 2 },
      { deltaT: 16, rating: 3 },
    ]);
  });

  it('excludes reviews before the date, includes reviews on it, and restarts truncated cards', () => {
    // noon(day) is 2024-01-01 + day at local noon, so day 10 is Jan 11.
    const rows: Revlog[] = [
      row(noon(0), 1, 3, 0),
      row(noon(3), 1, 4, 1),
      row(noon(10), 1, 2, 1), // on the cutoff date: kept, becomes the sequence start
      row(noon(25), 1, 3, 1),
    ];
    const cutoff = ignoreReviewsBeforeMs('2024-01-11');
    const [seq] = buildTrainingSet(rows, ROLLOVER, cutoff);
    expect(seq.items).toEqual([
      { deltaT: 0, rating: 2 },
      { deltaT: 15, rating: 3 },
    ]);
    expect(trainingReviewCount(buildTrainingSet(rows, ROLLOVER, cutoff))).toBe(1);
    // Without the cutoff the full history is used, as before.
    expect(trainingReviewCount(buildTrainingSet(rows, ROLLOVER))).toBe(3);
  });

  it('reviews before the cutoff do not affect the training set, count, or fit', () => {
    const revlog = simulate(80, 12, 99);
    const cutoff = noon(120);
    const flipped = revlog.map((r) =>
      r.id < cutoff && r.ease !== 0 ? { ...r, ease: (r.ease === 1 ? 4 : 1) as 1 | 4 } : r,
    );
    const a = buildTrainingSet(revlog, ROLLOVER, cutoff);
    const b = buildTrainingSet(flipped, ROLLOVER, cutoff);
    expect(b).toEqual(a);
    expect(trainingReviewCount(b)).toBe(trainingReviewCount(a));
    expect(trainingReviewCount(a)).toBeGreaterThan(50);
    const fitA = optimize(a, { iterations: 10 });
    const fitB = optimize(b, { iterations: 10 });
    expect(fitB.reviews).toBe(fitA.reviews);
    expect(fitB.w).toEqual(fitA.w);
    expect(fitB.before).toBe(fitA.before);
    expect(fitB.after).toBe(fitA.after);
  });

  it('a forget after the cutoff still requires a fresh learning review', () => {
    const rows: Revlog[] = [
      // Card 1: forgotten after the cutoff, then reviewed without relearning.
      row(noon(0), 1, 3, 0),
      row(noon(3), 1, 3, 1),
      row(noon(8), 1, 0, 4, 0), // forget
      row(noon(9), 1, 3, 1),
      row(noon(15), 1, 3, 1),
      // Card 2: same, but relearned after the forget.
      row(noon(0), 2, 3, 0),
      row(noon(3), 2, 3, 1),
      row(noon(8), 2, 0, 4, 0),
      row(noon(9), 2, 2, 0),
      row(noon(15), 2, 3, 1),
    ];
    const sets = buildTrainingSet(rows, ROLLOVER, noon(5));
    expect(sets.map((s) => s.cardId)).toEqual([2]);
  });

  it('a cutoff before all history keeps the first-learning-review rule', () => {
    const rows: Revlog[] = [row(noon(10), 1, 3, 1), row(noon(14), 1, 3, 1)];
    expect(buildTrainingSet(rows, ROLLOVER, noon(5))).toEqual([]);
  });
});

describe('evaluate / optimize', () => {
  const revlog = simulate(220, 12, 42);
  const data = buildTrainingSet(revlog, ROLLOVER);

  it('evaluate returns finite, sensible numbers', () => {
    const r = evaluate([...DEFAULT_W], data);
    expect(r.count).toBeGreaterThan(1500);
    expect(Number.isFinite(r.logLoss)).toBe(true);
    expect(r.logLoss).toBeGreaterThan(0);
    expect(Number.isFinite(r.rmse)).toBe(true);
    expect(r.rmse).toBeGreaterThanOrEqual(0);
    expect(r.rmse).toBeLessThan(1);
    // The generating weights should fit better than the defaults.
    expect(evaluate([...TRUE_W], data).logLoss).toBeLessThan(r.logLoss);
  });

  it('matches a reference replay built on nextMemoryState', () => {
    const w = [...TRUE_W];
    let sum = 0;
    let n = 0;
    for (const seq of data) {
      let state: MemoryState | null = null;
      for (const { deltaT, rating } of seq.items) {
        if (state && deltaT >= 1) {
          const p = retrievability(w, deltaT, state.stability);
          sum -= rating > 1 ? Math.log(p) : Math.log(1 - p);
          n++;
        }
        state = nextMemoryState(w, state, deltaT, rating);
      }
    }
    const got = evaluate(w, data);
    expect(got.count).toBe(n);
    expect(got.logLoss).toBeCloseTo(sum / n, 6);
  });

  it('refuses tiny histories with a friendly message', () => {
    const tiny = buildTrainingSet(simulate(3, 4, 7), ROLLOVER);
    expect(() => optimize(tiny)).toThrow(/Not enough review history to optimize/);
  });

  // The optimizer run takes ~4-5s on CI runners, right at Vitest's 5s default
  // timeout (5.2s on the main run, 4.3s on the branch run, identical results).
  // Give this test headroom; the ms < 10_000 assertion below stays the real
  // bound on optimizer speed, so a genuine slowdown still fails.
  it('reduces the log loss versus the defaults and respects the bounds', () => {
    const progress: number[] = [];
    const t0 = Date.now();
    const res = optimize(data, { onProgress: (f) => progress.push(f) });
    const ms = Date.now() - t0;
    const defaults = evaluate([...DEFAULT_W], data).logLoss;
    console.log(
      `optimizer: reviews=${res.reviews} default=${defaults.toFixed(4)} before=${res.before.toFixed(4)} ` +
        `after=${res.after.toFixed(4)} true=${evaluate([...TRUE_W], data).logLoss.toFixed(4)} ${ms}ms`,
    );
    expect(res.w).toHaveLength(21);
    res.w.forEach((x, i) => {
      expect(x).toBeGreaterThanOrEqual(W_BOUNDS[i][0]);
      expect(x).toBeLessThanOrEqual(W_BOUNDS[i][1]);
      expect(Math.abs(x * 1e4 - Math.round(x * 1e4))).toBeLessThan(1e-6);
    });
    expect(res.before).toBeCloseTo(defaults, 3);
    expect(res.after).toBeLessThan(res.before - 0.002);
    expect(evaluate(res.w, data).logLoss).toBeCloseTo(res.after, 6);
    expect(progress.at(-1)).toBe(1);
    expect(ms).toBeLessThan(10_000);
  }, 15_000);

  it('stops early on request and still returns usable weights', () => {
    let calls = 0;
    const res = optimize(data, { iterations: 100, shouldStop: () => ++calls > 3 });
    expect(res.after).toBeLessThanOrEqual(res.before);
    expect(res.w).toHaveLength(21);
  });
});

describe('optimizer validation (#46)', () => {
  // Same generating process as above: known non-default weights, so the
  // optimizer can be checked against ground truth instead of only against
  // its own training loss.
  const revlog = simulate(400, 12, 1234);
  const data = buildTrainingSet(revlog, ROLLOVER);
  // Deterministic split by card: every fifth sequence is held out.
  const train = data.filter((_, i) => i % 5 !== 0);
  const heldOut = data.filter((_, i) => i % 5 === 0);

  it('evaluate agrees with an independent ts-fsrs replay', async () => {
    const { FSRSAlgorithm, generatorParameters, forgetting_curve } = await import('ts-fsrs');
    const ref = new FSRSAlgorithm(
      generatorParameters({ w: [...TRUE_W], enable_fuzz: false, enable_short_term: true }),
    );
    let sum = 0;
    let n = 0;
    const bins = Array.from({ length: 20 }, () => ({ count: 0, pred: 0, actual: 0 }));
    for (const seq of heldOut) {
      let state: { stability: number; difficulty: number } | null = null;
      for (const { deltaT, rating } of seq.items) {
        if (state && deltaT >= 1) {
          const p = forgetting_curve([...TRUE_W], deltaT, state.stability);
          sum -= rating > 1 ? Math.log(p) : Math.log(1 - p);
          n++;
          const b = bins[Math.min(19, Math.floor(p * 20))];
          b.count++;
          b.pred += p;
          if (rating > 1) b.actual++;
        }
        state = ref.next_state(state, deltaT, rating as 1 | 2 | 3 | 4);
      }
    }
    const got = evaluate([...TRUE_W], heldOut);
    expect(got.count).toBe(n);
    expect(got.logLoss).toBeCloseTo(sum / n, 4);
    const rmse = Math.sqrt(
      bins.reduce((acc, b) => (b.count ? acc + b.count * ((b.pred - b.actual) / b.count) ** 2 : acc), 0) / n,
    );
    expect(got.rmse).toBeCloseTo(rmse, 4);
  });

  it(
    'held-out: training-split fit beats defaults on unseen cards and nears the generating weights',
    () => {
      const res = optimize(train);
      const heldDefault = evaluate([...DEFAULT_W], heldOut).logLoss;
      const heldTrue = evaluate([...TRUE_W], heldOut).logLoss;
      const heldFit = evaluate(res.w, heldOut).logLoss;
      console.log(
        `held-out: default=${heldDefault.toFixed(4)} fit=${heldFit.toFixed(4)} true=${heldTrue.toFixed(4)} ` +
          `train reviews=${res.reviews}`,
      );
      expect(heldFit).toBeLessThan(heldDefault);
      // Within a small margin of the generating weights' held-out loss:
      // the fit generalises rather than memorising the training split.
      expect(heldFit).toBeLessThan(heldTrue + 0.01);
    },
    20_000,
  );

  it(
    'synthetic parameter recovery: recovered weights move toward the generating weights',
    () => {
      const res = optimize(data);
      const dist = (w: readonly number[]) =>
        Math.sqrt(w.reduce((acc, x, i) => acc + (Math.log(Math.max(x, 1e-4)) - Math.log(Math.max(TRUE_W[i], 1e-4))) ** 2, 0));
      console.log(
        `recovery: dist default=${dist(DEFAULT_W).toFixed(3)} fit=${dist(res.w).toFixed(3)} ` +
          `w0-3 fit=${res.w.slice(0, 4).join(',')} true=${TRUE_W.slice(0, 4).join(',')} w20 fit=${res.w[20]} true=${TRUE_W[20]}`,
      );
      expect(dist(res.w)).toBeLessThan(dist(DEFAULT_W));
      // Decay was raised to 0.3 in TRUE_W; the fit moves that way too.
      expect(res.w[20]).toBeGreaterThan(DEFAULT_W[20]);
      expect(Math.abs(res.w[20] - TRUE_W[20])).toBeLessThan(Math.abs(DEFAULT_W[20] - TRUE_W[20]));
      // Initial stabilities were scaled up for Again/Hard/Good in TRUE_W.
      // Again and Good first ratings are common enough to recover the
      // direction individually; Hard first ratings are rare in the
      // generating process, so w[1] is only checked in aggregate.
      for (const i of [0, 2]) expect(res.w[i]).toBeGreaterThan(DEFAULT_W[i]);
      const initDist = (w: readonly number[]) =>
        Math.sqrt([0, 1, 2, 3].reduce((acc, i) => acc + (Math.log(w[i]) - Math.log(TRUE_W[i])) ** 2, 0));
      expect(initDist(res.w)).toBeLessThan(initDist(DEFAULT_W));
      expect(res.after).toBeLessThan(evaluate([...TRUE_W], data).logLoss + 0.005);
    },
    // Generous budget for slow shared hardware: the numerical fit itself
    // takes ~28s there, so 20s produced false timeouts (#247).
    60_000,
  );
});
