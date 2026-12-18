/**
 * Independent TypeScript scheduler implementation targeting Anki-compatible behavior.
 * Anki source is used as a behavioral reference; this module does not import or vendor
 * Anki source files. See THIRD_PARTY_NOTICES.md for the provenance note.
 */
import { type Card, CardState, type DeckConfig, type Rating, type Revlog, RevlogType, type SchedulerKind } from './types';
import { dayOf, dayStart } from './time';
import { orderByDeviceStream } from './event-order';
import { intervalFor, memoryFromSm2, type MemoryState, nextMemoryState, normalizeWeights } from './fsrs';

export interface SchedContext {
  now: number;
  /** Day number of `now`. */
  today: number;
  rolloverHour: number;
  conf: DeckConfig;
  scheduler: SchedulerKind;
  fuzz: boolean;
  /** Stable card identity used as the cross-device fuzz seed. */
  fuzzSeed?: string;
  /**
   * Pinned elapsed days for this computation (FIREBASE_SYNC_DESIGN.md §6.4).
   * Replay uses the pinned value, never recomputes it from `lastReview` and
   * the current clock: recomputation would give a different value if the
   * replay happens on a different day, or from a different base state under
   * concurrency. Falls back to the computed value when absent (old events).
   */
  elapsedDays?: number;
  /**
   * Pinned due-based elapsed days for a review card (#174): Anki derives
   * the SM-2 early/late branch and the Filtered revlog kind from
   * `interval - (due - today)`, not from the last review. Pinned like
   * `elapsedDays` so replay reproduces the originating computation even
   * when the replayed card's due differs under concurrency. Falls back
   * to the value computed from the card when absent (old events).
   */
  dueElapsedDays?: number;
  /**
   * Pinned reps at answer time: the fuzz-seed input (FIREBASE_SYNC_DESIGN.md
   * §6.4). Replay draws the same fuzz factor the originating device drew.
   * Falls back to the card's reps when absent (old events).
   */
  seedReps?: number;
  /**
   * Load-balancer snapshot (#176): the preset's due counts by day offset
   * from `today`, and the note's due-day offsets when sibling dispersion
   * applies (bury-reviews on). Absent means uniform fuzz: balancer off,
   * or replaying an event written before it existed. Pinned into the
   * review event so replay recomputes the same weighted pick.
   */
  loadBalancer?: LoadBalancerSnapshot;
}

/** Due-count snapshot the load balancer weighs candidate days against. */
export interface LoadBalancerSnapshot {
  /** Cards due per day offset from today (index 0 = today), same preset only. */
  counts: number[];
  /** Day offsets on which the answered card's note already has a card due, any preset. */
  siblingDays?: number[];
}

/**
 * Scheduler implementations that have written review events, per
 * FIREBASE_SYNC_DESIGN.md §6.4. Format is `{algorithm}-{major}/{implementation}`.
 */
export const SCHED_VERSIONS = { fsrs: 'fsrs-6/candidate-8', sm2: 'sm2/candidate-8' } as const;

/**
 * The original scheduler implementation, before learning fuzz was added
 * before the rollover conversion is judged (#87, candidate-2), before the
 * load balancer (#176, candidate-3), before Anki-compatible learning
 * revlog intervals (#175, candidate-4), before Again in relearning
 * recomputed the stored review interval (#173, candidate-5), before
 * (re)learning graduation matched Anki's Easy minimum and pre-rounding
 * (#172, candidate-6), before SM-2 early/late and the revlog kind
 * used due-based elapsed days (#174, candidate-7), and before SM-2
 * answers stopped maintaining an FSRS memory state and the smaller
 * state fields (learning-graduation lapses, ease floor/quantization,
 * SM-2 interval base, relearning Easy) matched Anki (#182,
 * candidate-8). Events
 * written before version pinning existed are labelled with these
 * versions when migrated, since they were computed by that
 * implementation.
 */
export const LEGACY_SCHED_VERSIONS = { fsrs: 'fsrs-6/candidate-1', sm2: 'sm2/candidate-1' } as const;

/**
 * Scheduler versions this build can replay. Bump only on an incompatible
 * scheduler change; an event carrying an unknown version freezes replay
 * for its card until the app is updated (see replay.ts). Older versions
 * stay supported: candidate-1 differs only in the narrow
 * fuzz-crosses-rollover window, candidate-2 events carry no pinned
 * load-balancer snapshot, so they replay with the uniform fuzz draw that
 * computed them, candidate-3 events include the pinned load-balancer
 * snapshot needed for deterministic review fuzz, candidate-4
 * differs only in the stored review interval during relearning,
 * candidate-5 differs only in (re)learning graduation intervals,
 * candidate-6 differs only in the SM-2 early/late branch and revlog
 * kind when the due date and last review disagree, and candidate-7
 * differs in the memory state SM-2 answers store and the smaller
 * state fields above.
 * Updated devices converge on the same outcome either way.
 */
export const SUPPORTED_SCHED_VERSIONS: ReadonlySet<string> = new Set([
  ...Object.values(SCHED_VERSIONS),
  'fsrs-6/candidate-7',
  'sm2/candidate-7',
  'fsrs-6/candidate-6',
  'sm2/candidate-6',
  'fsrs-6/candidate-5',
  'sm2/candidate-5',
  'fsrs-6/candidate-4',
  'sm2/candidate-4',
  'fsrs-6/candidate-3',
  'sm2/candidate-3',
  'fsrs-6/candidate-2',
  'sm2/candidate-2',
  ...Object.values(LEGACY_SCHED_VERSIONS),
]);

export interface Outcome {
  card: Card;
  revlogType: RevlogType;
  /** Interval recorded in the review log: days if positive, seconds if negative. */
  revlogIvl: number;
  lastIvl: number;
  /** Seconds until the card is next due, for the button labels. */
  secs: number;
  /** The card just hit the leech threshold. */
  leech: boolean;
}

export const RATINGS: Rating[] = [1, 2, 3, 4];

/** Mulberry32 seeded by stable card identity and repetition count. */
export function seededRandom(cardId: number | string, reps: number): number {
  let seed: number;
  if (typeof cardId === 'number') seed = cardId;
  else {
    // FNV-1a gives the same seed for a stable UUID on every device, even when
    // the local IndexedDB numeric card ids differ.
    seed = 2166136261;
    for (let i = 0; i < cardId.length; i++) seed = Math.imul(seed ^ cardId.charCodeAt(i), 16777619);
  }
  let t = (Math.imul(seed % 2147483647 | 0, 2654435761) ^ Math.imul(reps + 1, 1597334677)) >>> 0;
  t = (t + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const FUZZ_RANGES = [
  { start: 2.5, end: 7, factor: 0.15 },
  { start: 7, end: 20, factor: 0.1 },
  { start: 20, end: Infinity, factor: 0.05 },
];

/** The amount of review fuzz applied in both directions. */
function fuzzDelta(interval: number): number {
  if (interval < 2.5) return 0;
  return FUZZ_RANGES.reduce(
    (delta, range) => delta + range.factor * Math.max(Math.min(interval, range.end) - range.start, 0),
    1,
  );
}

/** Anki-compatible unbounded review fuzz range for a floating-point interval. */
export function fuzzRange(interval: number): [number, number] {
  const delta = fuzzDelta(interval);
  return [Math.round(interval - delta), Math.round(interval + delta)];
}

/** Constrain the fuzz range and retain a two-value range when the maximum permits it. */
export function constrainedFuzzBounds(interval: number, minimum: number, maximum: number): [number, number] {
  const min = Math.min(minimum, maximum);
  const bounded = Math.min(Math.max(interval, min), maximum);
  let [lower, upper] = fuzzRange(bounded);
  lower = Math.min(Math.max(lower, min), maximum);
  upper = Math.min(Math.max(upper, min), maximum);
  if (upper === lower && upper > 2 && upper < maximum) upper = lower + 1;
  return [lower, upper];
}

/** Minimum FSRS review interval that prevents fuzz from shortening the prior interval. */
export function minimumReviewFuzzInterval(interval: number, previousInterval: number, maximum: number): number {
  const rounded = Math.round(interval);
  const [, upper] = constrainedFuzzBounds(interval, 1, maximum);
  if (rounded > previousInterval) return previousInterval + 1;
  if (previousInterval <= upper) return previousInterval;
  return 0;
}

/** Apply Anki-compatible fuzz, minimum, and maximum constraints. */
export function constrainedIvl(
  raw: number,
  minimum: number,
  maxIvl: number,
  fuzz: boolean,
  rand: number,
): number {
  const min = Math.max(1, Math.min(minimum, maxIvl));
  if (!fuzz) return Math.max(min, Math.min(Math.round(raw), maxIvl));
  const [lower, upper] = constrainedFuzzBounds(raw, min, maxIvl);
  return Math.max(1, Math.min(Math.floor(lower + rand * (1 + upper - lower)), maxIvl));
}

/** Anki balances intervals up to 90 days; longer ones draw uniform fuzz. */
export const MAX_LOAD_BALANCE_INTERVAL = 90;
/** Days of due counts the balancer looks at: 90 days plus 10% headroom, as in Anki. */
export const LOAD_BALANCE_DAYS = 99;

/**
 * A preset's easy days as seven values, Monday first (1 normal, 0.5
 * reduced, 0 minimum). Configs stored before #176, or carrying a
 * malformed list, read as all normal, matching Anki's empty-list rule.
 */
export function easyDaysOf(conf: Pick<DeckConfig, 'easyDays'>): number[] {
  const days = conf.easyDays;
  if (!Array.isArray(days) || days.length !== 7 || days.some((d) => typeof d !== 'number' || !Number.isFinite(d))) {
    return [1, 1, 1, 1, 1, 1, 1];
  }
  return [...days];
}

/** Weekday of a day number, Monday = 0, as Anki indexes easy days. */
function weekdayOf(day: number, rolloverHour: number): number {
  return (new Date(dayStart(day, rolloverHour)).getDay() + 6) % 7;
}

/**
 * Easy-day weight modifiers for the candidate days, following Anki's
 * `calculate_easy_days_modifiers`: minimum days are nearly excluded
 * (0.0001, so an all-minimum range still picks something), normal days
 * pass at 1, and a reduced day passes only while its normalized count
 * stays at or under the other candidate days' average load.
 */
function easyDayModifiers(easyDays: number[], weekdays: number[], counts: number[]): number[] {
  const loadModifier = (value: number) => (value === 1 ? 1 : value === 0 ? 0.0001 : 0.5);
  const totalCount = counts.reduce((sum, n) => sum + n, 0);
  const totalPercents = weekdays.reduce((sum, weekday) => sum + loadModifier(easyDays[weekday]), 0);
  return weekdays.map((weekday, i) => {
    const value = easyDays[weekday];
    if (value !== 1 && value !== 0) {
      const otherTotal = totalCount - counts[i];
      const otherPercents = totalPercents - 0.5;
      const normalized = counts[i] / 0.5;
      const threshold = otherTotal / otherPercents;
      return normalized > threshold ? 0.0001 : 1;
    }
    return loadModifier(value);
  });
}

/**
 * Sibling-dispersion modifiers: a candidate day holding a sibling is
 * nearly excluded, and nearby days are discounted in steps out to five
 * days away, as in Anki's `calculate_sibling_modifiers`.
 */
function siblingModifiers(lower: number, upper: number, siblingDays: number[] | undefined): number[] {
  const modifiers = new Array<number>(upper - lower + 1).fill(1);
  if (!siblingDays) return modifiers;
  const steps = [1, 0.8, 0.6, 0.4, 0.2, 0.000001, 0.2, 0.4, 0.6, 0.8, 1];
  for (const siblingDay of new Set(siblingDays)) {
    for (let s = 0; s < steps.length; s++) {
      const index = siblingDay + (s - 5) - lower;
      if (index >= 0 && index < modifiers.length) modifiers[index] *= steps[s];
    }
  }
  return modifiers;
}

/**
 * The load balancer's weighted pick within the constrained fuzz bounds
 * (#176), following Anki's `find_interval` and `select_weighted_interval`.
 * Each candidate day weighs `(1 / dueCount)^2.15 * (1 / interval)^3`,
 * times its easy-day and sibling modifiers; a day with nothing due
 * weighs a flat 1.0 (modifiers included in that flat weight, as in
 * Anki). The same seeded `rand` the uniform draw uses makes the pick,
 * so preview, answer, and replay agree given the same snapshot.
 *
 * Returns null where Anki falls back to uniform fuzz: interval or
 * minimum past 90 days, or no cards due in range for the preset at all
 * (Anki's per-preset day map simply has no entry then).
 */
export function balancedIvl(
  raw: number,
  minimum: number,
  maxIvl: number,
  rand: number,
  snapshot: LoadBalancerSnapshot,
  easyDays: number[],
  today: number,
  rolloverHour: number,
): number | null {
  if (Math.trunc(raw) > MAX_LOAD_BALANCE_INTERVAL || Math.trunc(minimum) > MAX_LOAD_BALANCE_INTERVAL) return null;
  if (!snapshot.counts.some((n) => n > 0)) return null;
  const min = Math.max(1, Math.min(minimum, maxIvl));
  const [lower, upper] = constrainedFuzzBounds(raw, min, maxIvl);
  const candidates: number[] = [];
  for (let ivl = lower; ivl <= upper; ivl++) candidates.push(ivl);
  const counts = candidates.map((ivl) => snapshot.counts[ivl] ?? 0);
  const weekdays = candidates.map((ivl) => weekdayOf(today + ivl, rolloverHour));
  const easy = easyDayModifiers(easyDays, weekdays, counts);
  const sibling = siblingModifiers(lower, upper, snapshot.siblingDays);
  const weights = candidates.map((ivl, i) =>
    counts[i] === 0 ? 1 : Math.pow(1 / counts[i], 2.15) * Math.pow(1 / ivl, 3) * sibling[i] * easy[i],
  );
  const total = weights.reduce((sum, w) => sum + w, 0);
  let pick = rand * total;
  for (let i = 0; i < candidates.length; i++) {
    pick -= weights[i];
    if (pick < 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

type StepResult = { kind: 'step'; step: number; mins: number } | { kind: 'graduate'; easy: boolean };

const DAY_SECS = 86_400;

function stepSecs(mins: number): number {
  return Math.max(0, Math.floor(mins * 60));
}

function maybeRoundInDays(secs: number): number {
  return secs > DAY_SECS ? Math.round(secs / DAY_SECS) * DAY_SECS : secs;
}

/** Anki-compatible learning/relearning step transitions using integer seconds. */
export function stepOutcome(steps: number[], current: number, g: Rating): StepResult {
  if (steps.length === 0) return { kind: 'graduate', easy: g === 4 };
  const cur = Math.max(0, Math.min(current, steps.length - 1));
  const asMins = (secs: number) => secs / 60;
  switch (g) {
    case 1:
      return { kind: 'step', step: 0, mins: asMins(stepSecs(steps[0])) };
    case 2: {
      const currentSecs = stepSecs(steps[cur]);
      if (cur !== 0) return { kind: 'step', step: cur, mins: asMins(currentSecs) };
      const hardSecs = steps.length > 1
        ? Math.floor((currentSecs + stepSecs(steps[1])) / 2)
        : Math.min(Math.floor((currentSecs * 3) / 2), currentSecs + DAY_SECS);
      return { kind: 'step', step: cur, mins: asMins(maybeRoundInDays(hardSecs)) };
    }
    case 3:
      if (cur + 1 >= steps.length) return { kind: 'graduate', easy: false };
      return { kind: 'step', step: cur + 1, mins: asMins(stepSecs(steps[cur + 1])) };
    case 4:
      return { kind: 'graduate', easy: true };
  }
}

export function elapsedDays(card: Card, ctx: Pick<SchedContext, 'today' | 'rolloverHour'>): number {
  if (!card.lastReview) return 0;
  return Math.max(0, ctx.today - dayOf(card.lastReview, ctx.rolloverHour));
}

/**
 * Due-based elapsed days for a review card, as Anki derives them in
 * `answering/current.rs` (`normal_study_state`): `interval - (due -
 * today)`, floored at 0. This, not the last-review elapsed, decides
 * early versus late for the SM-2 formulas and the Filtered revlog kind
 * (`states/review.rs` `days_late`); FSRS memory keeps the last-review
 * elapsed above. In a normal deck Anki caps due at today, so a review
 * there is never early however the due date was edited; a card gathered
 * into a filtered deck (`odid` set) keeps its original due (`odue`),
 * uncapped, so early reviews stay possible there.
 */
export function dueElapsedDays(card: Card, today: number): number {
  if (card.state !== CardState.Review) return 0;
  const gathered = card.odid !== undefined;
  const due = gathered ? (card.odue ?? card.due) : Math.min(card.due, today);
  return Math.max(0, card.ivl - (due - today));
}

/**
 * Reconstructs the FSRS memory state using Anki's revlog rules.
 *
 * A complete history starts at the first entry in the most recent learning
 * sequence. When learning history is absent or truncated, the first
 * interday user review seeds a starting state from its interval and factor;
 * later reviews are replayed from that state. Manual entries and
 * cramming/preview entries (Filtered with factor 0) are excluded. Early
 * reviews recorded as Filtered with a non-zero factor participate in
 * reconstruction. A manual entry with factor 0 is a reset boundary.
 */
export function memoryFromRevlog(
  revlogs: readonly Revlog[],
  w: readonly number[],
  retention: number,
  today: number,
  rolloverHour: number,
): MemoryState | null {
  if (!revlogs.length) return null;
  const timestamp = (entry: Revlog) => entry.occurredAt ?? entry.id;
  const ordered = orderByDeviceStream(revlogs);
  let firstLearning = -1;
  let firstInterday = -1;

  // Work backwards to find the most recent learning sequence, or the first
  // usable interday review when the learning portion of the log is missing.
  for (let i = ordered.length - 1; i >= 0; i--) {
    const entry = ordered[i];
    // Anki excludes cramming/preview rows, which are Filtered with factor 0.
    // Early reviews in rescheduling filtered decks retain a non-zero factor
    // and participate in FSRS memory reconstruction.
    if (entry.type === RevlogType.Filtered && entry.factor === 0) continue;
    const hasRating = entry.ease >= 1 && entry.ease <= 4;

    if (hasRating && (entry.ivl >= 1 || entry.ivl <= -86400)) firstInterday = i;

    if (hasRating && entry.type === RevlogType.Learn) {
      firstLearning = i;
      continue;
    }

    if (entry.type === RevlogType.Manual && entry.factor === 0) {
      // Forget/reset invalidates earlier history. Preserve only reviews after
      // the reset; if none exist, there is no memory state to reconstruct.
      if (firstLearning >= 0 || firstInterday >= 0) break;
      return null;
    }

    if (firstLearning >= 0) break;
  }

  let state: MemoryState | null = null;
  let replayFrom: number;
  if (firstLearning >= 0) {
    replayFrom = firstLearning;
  } else if (firstInterday >= 0) {
    const first = ordered[firstInterday];
    const easeFactor = first.factor === 0 ? 2.5 : first.factor / 1000;
    state = memoryFromSm2(w, Math.max(first.ivl, 1), easeFactor, retention);
    // FSRS stores shifted difficulty in factor (100–1100); SM-2 ease
    // factors are above that range. Recover D from Anki's shifted value.
    if (easeFactor <= 1.1) {
      state.difficulty = (easeFactor - 0.1) * 9 + 1;
    }
    replayFrom = firstInterday + 1;
  } else {
    return null;
  }

  // A truncated history's first interday review is represented by the
  // starting state, but its timestamp still anchors the next review's delta.
  let previousElapsed: number | undefined =
    firstLearning >= 0
      ? undefined
      : Math.max(0, today - dayOf(timestamp(ordered[firstInterday]), rolloverHour));
  for (const entry of ordered.slice(replayFrom)) {
    // Manual rows and zero-factor Filtered rows are excluded. A non-zero
    // Filtered row is an early review from a rescheduling filtered deck and
    // affects memory just like a review in the normal queue.
    if (
      entry.ease < 1 ||
      entry.ease > 4 ||
      (entry.type !== RevlogType.Learn &&
        entry.type !== RevlogType.Review &&
        entry.type !== RevlogType.Relearn &&
        !(entry.type === RevlogType.Filtered && entry.factor !== 0))
    ) {
      continue;
    }
    const elapsed = Math.max(0, today - dayOf(timestamp(entry), rolloverHour));
    const delta = previousElapsed === undefined ? 0 : Math.max(0, previousElapsed - elapsed);
    state = nextMemoryState(w, state, delta, entry.ease);
    previousElapsed = elapsed;
  }
  return state;
}

/** The card's current FSRS memory state, replaying history before the SM-2 fallback. */
export function currentMemory(
  card: Card,
  w: readonly number[],
  retention: number,
  revlogs: readonly Revlog[] = [],
  timing?: Pick<SchedContext, 'today' | 'rolloverHour'>,
): MemoryState | null {
  if (card.stability && card.difficulty) return { stability: card.stability, difficulty: card.difficulty };
  if (timing) {
    const replayed = memoryFromRevlog(revlogs, w, retention, timing.today, timing.rolloverHour);
    if (replayed) return replayed;
  }
  if (card.state === CardState.Review || card.state === CardState.Relearning) {
    return memoryFromSm2(w, card.ivl, card.ease, retention);
  }
  return null;
}

/**
 * Anki's `fsrs_allow_short_term` (rslib `card_state_updater`): FSRS must be
 * on, and the parameters must carry short-term stability. Anki allows it when
 * the stored params have length >= 19 with w[17] > 0 and w[18] > 0, or when
 * no params are stored (the built-in defaults, which have w[17], w[18] > 0).
 * A 17-weight FSRS-4.5 vector has no short-term weights, so it stays off
 * after migration too (w[17] = w[18] = 0). Checked against the raw stored
 * params, as Anki does, not the normalized weights.
 *
 * Anki also has a `fsrs_short_term_with_steps` deck option (default off)
 * that extends short-term scheduling to the graduation point when steps are
 * configured. This app has no such option yet, so short-term applies only
 * when the step list is empty, matching Anki's default for that option.
 */
export function fsrsAllowShortTerm(scheduler: SchedulerKind, params: readonly number[] | undefined): boolean {
  if (scheduler !== 'fsrs') return false;
  if (!params || params.length === 0) return true;
  if (params.length >= 19) return params[17] > 0 && params[18] > 0;
  return false;
}

/**
 * Anki stores ease factor in thousandths (the card's `factor` column),
 * so a stored ease is always quantized to 0.001 (#182).
 */
function quantizeEase(ease: number): number {
  return Math.round(ease * 1000) / 1000;
}

/** Computes what each of the four ratings would do to the card. */
export function nextStates(card: Card, ctx: SchedContext, revlogs: readonly Revlog[] = []): Record<Rating, Outcome> {
  const { conf, now, today } = ctx;
  const fsrs = ctx.scheduler === 'fsrs';
  const w = normalizeWeights(conf.fsrsParams);
  const shortTermAllowed = fsrsAllowShortTerm(ctx.scheduler, conf.fsrsParams);
  const retention = conf.desiredRetention;
  const elapsed = ctx.elapsedDays ?? elapsedDays(card, ctx);
  const rand = seededRandom(ctx.fuzzSeed ?? card.uid ?? card.id, ctx.seedReps ?? card.reps);
  // The SM-2 fallback derives state with the config's historical retention, as Anki does
  // (`set_memory_state` passes `historical_retention`, default 0.9) — not desired
  // retention, which only drives the intervals below. Older stored configs lack the field.
  const prevMem = currentMemory(card, w, conf.historicalRetention ?? 0.9, revlogs, ctx);
  const mems = Object.fromEntries(
    RATINGS.map((g) => [g, nextMemoryState(w, card.state === CardState.New ? null : prevMem, elapsed, g)]),
  ) as Record<Rating, MemoryState>;

  const base = (g: Rating): Card => {
    const c: Card = {
      ...card,
      reps: card.reps + 1,
      lastReview: now,
      mod: now,
      ease: quantizeEase(card.ease),
    };
    if (fsrs) {
      c.stability = mems[g].stability;
      c.difficulty = mems[g].difficulty;
    } else {
      // Anki stores memory_state as None under SM-2 (#182): an SM-2
      // answer maintains no FSRS state, so switching to FSRS later
      // reconstructs from the revlog or the SM-2 fallback, as Anki
      // does, instead of preferring a silently maintained state. The
      // keys must be absent, not present-with-undefined (#149).
      delete c.stability;
      delete c.difficulty;
    }
    return c;
  };
  const fsrsIvl = (g: Rating) => intervalFor(w, mems[g].stability, retention);
  const fit = (raw: number, minimum: number, fuzz = ctx.fuzz) => {
    // Review fuzz goes through the load balancer first, as in Anki;
    // where it declines (long intervals, empty preset) the uniform
    // draw applies. No fuzz means no balancer either.
    if (fuzz && ctx.loadBalancer) {
      const balanced = balancedIvl(
        raw,
        minimum,
        conf.maxIvl,
        rand,
        ctx.loadBalancer,
        easyDaysOf(conf),
        today,
        ctx.rolloverHour,
      );
      if (balanced !== null) return balanced;
    }
    return constrainedIvl(raw, minimum, conf.maxIvl, fuzz, rand);
  };
  // FSRS (re)learning graduation pre-rounds the interval before fuzz,
  // as Anki does (`interval.round().max(1.0)` in `learning.rs` /
  // `relearning.rs`, #172). Review passing intervals are not
  // pre-rounded on either side, so they keep using `fit` directly.
  const graduationFit = (raw: number, minimum = 1) => fit(Math.max(1, Math.round(raw)), minimum);
  // Anki's FSRS Easy minimum is the fuzzed Good graduation interval + 1,
  // unconditionally: even when Good itself only advances a learning
  // step, and in relearning as in learning (#172). SM-2 learning Easy
  // has no such minimum; it uses the configured easy interval as-is.
  const fsrsEasyMinimum = () => graduationFit(fsrsIvl(3)) + 1;
  const secsUntilRollover = Math.max(
    0,
    Math.floor((dayStart(today + 1, ctx.rolloverHour) - now) / 1000),
  );
  const learningInterval = (
    c: Card,
    state: CardState,
    step: number,
    rawSecs: number,
    type: RevlogType,
  ): Outcome => {
    c.state = state;
    c.step = step;
    // Anki converts the scheduled interval to days before adding fuzz.
    // Fuzz affects an intraday due timestamp only; the revlog and button
    // label retain the unfuzzed interval.
    const extra = ctx.fuzz ? Math.floor(Math.min(rawSecs * 0.25, 300)) : 0;
    const dueSecs = rawSecs + (extra > 0 ? Math.floor(rand * extra) : 0);
    if (rawSecs >= secsUntilRollover) {
      const days = Math.floor((rawSecs - secsUntilRollover) / DAY_SECS) + 1;
      c.due = dayStart(today + days, ctx.rolloverHour);
      return { card: c, revlogType: type, revlogIvl: days, lastIvl, secs: days * DAY_SECS, leech: false };
    }
    c.due = now + dueSecs * 1000;
    return { card: c, revlogType: type, revlogIvl: -rawSecs, lastIvl, secs: rawSecs, leech: false };
  };
  // Anki reconstructs the current (re)learning state's scheduled seconds
  // from the configured step for the card's remaining steps
  // (`answering/current.rs`: `current_delay_secs(remaining_steps)`), not
  // from the interval the previous answer scheduled. A first-step Hard
  // delay (330s on [1, 10]) and an FSRS short-term delay with empty steps
  // are therefore not what the next answer records as `lastIvl`: Anki
  // records the current step's seconds, or 0 with no steps. Matching that
  // reconstruction keeps exported revlogs identical to Anki's for the same
  // answers, and needs no history, so replay derives it from the same
  // pinned card and config on every device.
  const currentStepLastIvl = (steps: readonly number[]): number => {
    if (steps.length === 0) return 0;
    const step = Math.max(0, Math.min(card.step, steps.length - 1));
    const mins = steps[step];
    const secs = stepSecs(mins);
    return secs >= secsUntilRollover
      ? Math.floor((secs - secsUntilRollover) / DAY_SECS) + 1
      : -secs;
  };
  const lastIvl =
    card.state === CardState.Review
      ? card.ivl
      : card.state === CardState.Learning
        ? currentStepLastIvl(conf.learnSteps)
        : card.state === CardState.Relearning
          ? currentStepLastIvl(conf.relearnSteps)
          : 0;

  const learnStep = (c: Card, state: CardState, step: number, mins: number, type: RevlogType): Outcome =>
    learningInterval(c, state, step, stepSecs(mins), type);
  const toReview = (c: Card, ivl: number, type: RevlogType): Outcome => {
    c.state = CardState.Review;
    c.step = 0;
    c.ivl = ivl;
    c.due = today + ivl;
    return { card: c, revlogType: type, revlogIvl: ivl, lastIvl, secs: ivl * 86400, leech: false };
  };
  /**
   * A sub-day (re)learning outcome: the card stays in Learning/Relearning,
   * due in `rawIvl` days. Anki (`learning.rs`, `relearning.rs`, `review.rs`)
   * truncates the FSRS interval to whole seconds, `(interval * 86400) as u32`.
   * The caller sets `c.ivl` first when the state carries a review interval
   * (relearning); learning cards keep their interval as-is, like `learnStep`.
   */
  const shortTermLearn = (c: Card, state: CardState, step: number, rawIvl: number, type: RevlogType): Outcome =>
    learningInterval(c, state, step, Math.floor(rawIvl * DAY_SECS), type);

  const out = {} as Record<Rating, Outcome>;

  if (card.state === CardState.New || card.state === CardState.Learning) {
    const steps = conf.learnSteps;
    const cur = card.state === CardState.New ? 0 : card.step;
    for (const g of RATINGS) {
      const c = base(g);
      const res = stepOutcome(steps, cur, g);
      if (res.kind === 'step') {
        out[g] = learnStep(c, CardState.Learning, res.step, res.mins, RevlogType.Learn);
        continue;
      }
      // Steps exhausted: with FSRS short-term scheduling and no steps
      // configured, a sub-day FSRS interval stays in learning, due in hours,
      // instead of graduating to a 1-day review (Anki `learning.rs`).
      // Easy always graduates, measured against the Good graduation
      // interval whether or not Good itself graduates.
      if (fsrs && g !== 4 && shortTermAllowed && steps.length === 0) {
        const raw = fsrsIvl(g);
        if (raw < 0.5) {
          out[g] = shortTermLearn(c, CardState.Learning, 0, raw, RevlogType.Learn);
          continue;
        }
      }
      c.ease = quantizeEase(conf.startingEase);
      // Anki's learning graduation builds a fresh ReviewState, whose
      // lapses default to 0 (#182); relearning graduation keeps them.
      c.lapses = 0;
      let ivl: number;
      if (fsrs) {
        ivl = graduationFit(fsrsIvl(g), res.easy ? fsrsEasyMinimum() : 1);
      } else {
        const raw = res.easy ? conf.easyIvl : conf.graduatingIvl;
        ivl = fit(raw, 1);
      }
      out[g] = toReview(c, ivl, RevlogType.Learn);
    }
    return out;
  }

  if (card.state === CardState.Review) {
    // Early/late and the revlog kind follow the due date (#174); the
    // last-review `elapsed` above still drives FSRS memory only.
    const dueElapsed = ctx.dueElapsedDays ?? dueElapsedDays(card, today);
    const reviewRevlogType = dueElapsed < card.ivl ? RevlogType.Filtered : RevlogType.Review;

    // Again: lapse. FSRS stores its un-fuzzed memory-model interval; SM-2
    // applies the configured lapse multiplier, bounds, and review fuzz.
    {
      const c = base(1);
      c.lapses = card.lapses + 1;
      c.ease = quantizeEase(Math.max(1.3, (card.ease || conf.startingEase) - 0.2));
      const rawFsrsAgain = fsrs ? fsrsIvl(1) : 0;
      const lapseIvl = fsrs
        ? Math.max(1, Math.round(rawFsrsAgain))
        : fit(Math.max(card.ivl, 1) * conf.lapseMult, conf.minIvl);
      let o: Outcome;
      if (conf.relearnSteps.length) {
        c.ivl = lapseIvl;
        o = learnStep(c, CardState.Relearning, 0, conf.relearnSteps[0], reviewRevlogType);
      } else if (fsrs && shortTermAllowed && rawFsrsAgain < 0.5) {
        c.ivl = lapseIvl;
        o = shortTermLearn(c, CardState.Relearning, 0, rawFsrsAgain, reviewRevlogType);
      } else {
        o = toReview(c, lapseIvl, reviewRevlogType);
      }
      o.leech = isLeech(c.lapses, conf.leechThreshold);
      out[1] = o;
    }

    const ease = card.ease || conf.startingEase;
    let hard: number;
    let good: number;
    let easy: number;
    if (fsrs) {
      const hardRaw = fsrsIvl(2);
      const goodRaw = fsrsIvl(3);
      const easyRaw = fsrsIvl(4);
      const hardMinimum = Math.max(minimumReviewFuzzInterval(hardRaw, card.ivl, conf.maxIvl), 1);
      hard = fit(hardRaw, hardMinimum);
      const goodMinimum = Math.max(minimumReviewFuzzInterval(goodRaw, card.ivl, conf.maxIvl), hard + 1);
      good = fit(goodRaw, goodMinimum);
      const easyMinimum = Math.max(minimumReviewFuzzInterval(easyRaw, card.ivl, conf.maxIvl), good + 1);
      easy = fit(easyRaw, easyMinimum);
    } else {
      const daysLate = Math.max(0, dueElapsed - card.ivl);
      const mod = conf.ivlModifier;
      if (dueElapsed < card.ivl) {
        // Anki uses separate, non-fuzzed formulas for early reviews.
        const scheduled = Math.max(card.ivl, 1);
        const elapsedEase = Math.max(dueElapsed * ease, scheduled);
        const reducedEasyBonus = conf.easyBonus - (conf.easyBonus - 1) / 2;
        hard = fit(Math.max(dueElapsed * conf.hardFactor, scheduled * conf.hardFactor / 2) * mod, 1, false);
        good = fit(elapsedEase * mod, 1, false);
        easy = fit(elapsedEase * reducedEasyBonus * mod, 1, false);
      } else {
        // Anki's non-early formulas base on max(scheduled_days, 1)
        // (#182), which differs from the raw interval only at ivl 0.
        const scheduled = Math.max(card.ivl, 1);
        const hardMinimum = conf.hardFactor <= 1 ? 1 : card.ivl + 1;
        hard = fit(scheduled * conf.hardFactor * mod, hardMinimum);
        const goodMinimum = conf.hardFactor <= 1 ? card.ivl + 1 : hard + 1;
        good = fit((scheduled + daysLate / 2) * ease * mod, goodMinimum);
        easy = fit((scheduled + daysLate) * ease * conf.easyBonus * mod, good + 1);
      }
    }

    const ivls: Record<2 | 3 | 4, number> = { 2: hard, 3: good, 4: easy };
    // Anki floors only the Hard penalty at 1.3: Good preserves ease
    // exactly and Easy adds 0.15 with no floor, which differs from a
    // blanket floor only for a stored ease below 1.3 (#182).
    const nextEase: Record<2 | 3 | 4, number> = {
      2: Math.max(1.3, ease - 0.15),
      3: ease,
      4: ease + 0.15,
    };
    for (const g of [2, 3, 4] as const) {
      const c = base(g);
      c.ease = quantizeEase(nextEase[g]);
      out[g] = toReview(c, ivls[g], reviewRevlogType);
    }
    return out;
  }

  // Relearning
  const steps = conf.relearnSteps;
  for (const g of RATINGS) {
    const c = base(g);
    const res = stepOutcome(steps, card.step, g);
    if (res.kind === 'step') {
      if (g === 1) {
        // Anki re-applies `failing_review_interval` on every Again while
        // relearning and stores it as the card's review interval (#173).
        // Under SM-2 this re-lapses from the current stored interval;
        // under FSRS it stores the fresh, unfuzzed Again interval.
        c.ivl = fsrs
          ? Math.max(1, Math.round(fsrsIvl(1)))
          : fit(Math.max(card.ivl, 1) * conf.lapseMult, conf.minIvl);
      }
      out[g] = learnStep(c, CardState.Relearning, res.step, res.mins, RevlogType.Relearn);
      continue;
    }
    // Steps exhausted: FSRS short-term, as in the learning branch
    // (Anki `relearning.rs`). Easy always graduates. The stored review
    // interval is the fitted sub-day interval, as in Anki's relearn state.
    if (fsrs && g !== 4 && shortTermAllowed && steps.length === 0) {
      const raw = fsrsIvl(g);
      if (raw < 0.5) {
        c.ivl = fit(raw, 1);
        out[g] = shortTermLearn(c, CardState.Relearning, 0, raw, RevlogType.Relearn);
        continue;
      }
    }
    let ivl: number;
    if (fsrs) {
      ivl = graduationFit(fsrsIvl(g), res.easy ? fsrsEasyMinimum() : 1);
    } else if (g === 1) {
      // No relearn steps: Again graduates straight to review, so the
      // re-lapsed interval is the graduation interval (#173).
      ivl = fit(Math.max(card.ivl, 1) * conf.lapseMult, conf.minIvl);
    } else if (res.easy) {
      // Anki's relearning Easy is scheduled_days + 1 (#182), not
      // max(1, scheduled_days) + 1; the two differ at ivl 0.
      ivl = Math.max(1, card.ivl + 1);
    } else {
      ivl = Math.max(1, card.ivl);
    }
    out[g] = toReview(c, ivl, RevlogType.Relearn);
  }
  return out;
}

export function isLeech(lapses: number, threshold: number): boolean {
  if (threshold <= 0 || lapses < threshold) return false;
  const every = Math.max(1, Math.ceil(threshold / 2));
  return (lapses - threshold) % every === 0;
}

export const DEFAULT_CONFIG: Omit<DeckConfig, 'id' | 'uid' | 'rev' | 'v' | 'name' | 'mod'> = {
  newPerDay: 10,
  revPerDay: 9999,
  learnSteps: [1, 10],
  relearnSteps: [10],
  graduatingIvl: 1,
  easyIvl: 4,
  startingEase: 2.5,
  easyBonus: 1.3,
  hardFactor: 1.2,
  ivlModifier: 1,
  maxIvl: 36500,
  lapseMult: 0,
  minIvl: 1,
  leechThreshold: 8,
  leechAction: 'tag',
  // Anki's defaults: sibling burying is opt-in per preset. This only
  // seeds new profiles and presets; stored configs keep their values.
  buryNew: false,
  buryReview: false,
  buryInterday: false,
  newOrder: 'due',
  newGather: 'deck',
  newSort: 'template',
  reviewSort: 'due',
  newMix: 'mix',
  interdayMix: 'mix',
  desiredRetention: 0.9,
  historicalRetention: 0.9,
  easyDays: [1, 1, 1, 1, 1, 1, 1],
  fsrsParams: [],
};
