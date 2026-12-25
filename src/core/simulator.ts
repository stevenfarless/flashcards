// Retention simulator (#46): projects review workload and memorized cards
// over a horizon for candidate desired retentions, in the spirit of Anki's
// FSRS simulator. Expected-value simulation: no RNG, so the same inputs
// always give the same table. Each due card is reviewed on its due day;
// recall probability is its retrievability then, and its stability moves to
// the probability-weighted recall (Good) / forget outcome. New cards enter
// at the preset's daily rate as Good first reviews and join the same cycle.
// It is an estimate for comparing retentions, not a prediction: real
// ratings vary, daily limits and days off are not modelled.

import {
  initDifficulty,
  initStability,
  intervalFor,
  nextDifficulty,
  nextForgetStability,
  nextRecallStability,
  retrievability,
} from './fsrs';

export interface SimCard {
  stability: number;
  difficulty: number;
  /** Days from today until due; negative means overdue (reviewed today). */
  dueInDays: number;
  /** Days since the last review, for the first retrievability. */
  elapsedDays: number;
}

export interface SimResult {
  retention: number;
  /** Mean reviews per day over the horizon (new-card first reviews excluded). */
  reviewsPerDay: number;
  totalReviews: number;
  /** Expected memorized cards at the horizon: sum of retrievability. */
  memorized: number;
  /** Cards in the simulated pool at the horizon. */
  cards: number;
}

export interface SimOptions {
  days?: number;
  newPerDay?: number;
  maxIvl?: number;
}

interface Live {
  s: number;
  d: number;
  /** Day index of the last review (negative for pre-existing cards). */
  lastDay: number;
}

export function simulateRetention(
  w: readonly number[],
  cards: readonly SimCard[],
  retention: number,
  opts: SimOptions = {},
): SimResult {
  const days = Math.max(1, Math.floor(opts.days ?? 365));
  const newPerDay = Math.max(0, Math.floor(opts.newPerDay ?? 0));
  const maxIvl = Math.max(1, opts.maxIvl ?? 36500);
  const buckets: Live[][] = Array.from({ length: days }, () => []);
  const live: Live[] = [];
  const schedule = (card: Live, fromDay: number) => {
    const ivl = Math.min(maxIvl, Math.max(1, Math.round(intervalFor(w, card.s, retention))));
    const due = fromDay + ivl;
    if (due < days) buckets[due].push(card);
  };
  for (const c of cards) {
    if (!(c.stability > 0) || !Number.isFinite(c.stability)) continue;
    const card: Live = {
      s: c.stability,
      d: Math.min(10, Math.max(1, c.difficulty || 5)),
      lastDay: -Math.max(0, c.elapsedDays),
    };
    live.push(card);
    const due = Math.max(0, Math.floor(c.dueInDays));
    if (due < days) buckets[due].push(card);
  }
  let totalReviews = 0;
  for (let day = 0; day < days; day++) {
    for (let i = 0; i < newPerDay; i++) {
      const card: Live = { s: initStability(w, 3), d: Math.min(10, Math.max(1, initDifficulty(w, 3))), lastDay: day };
      live.push(card);
      schedule(card, day);
    }
    for (const card of buckets[day]) {
      totalReviews++;
      const elapsed = Math.max(0, day - card.lastDay);
      const r = retrievability(w, elapsed, card.s);
      const recalled = nextRecallStability(w, card.d, card.s, r, 3);
      const forgotten = nextForgetStability(w, card.d, card.s, r);
      card.s = r * recalled + (1 - r) * forgotten;
      card.d = r * nextDifficulty(w, card.d, 3) + (1 - r) * nextDifficulty(w, card.d, 1);
      card.lastDay = day;
      schedule(card, day);
    }
    buckets[day] = [];
  }
  let memorized = 0;
  for (const card of live) memorized += retrievability(w, Math.max(0, days - card.lastDay), card.s);
  return {
    retention,
    reviewsPerDay: totalReviews / days,
    totalReviews,
    memorized,
    cards: live.length,
  };
}
