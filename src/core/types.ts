export const enum CardState {
  New = 0,
  Learning = 1,
  Review = 2,
  Relearning = 3,
}

/** Current record schema version (see FIREBASE_SYNC_DESIGN.md §8). */
export const SCHEMA_VERSION = 1;

/** Stable cross-device identity for a record: UUIDv4. */
export function newUuid(): string {
  return crypto.randomUUID();
}

export type Rating = 1 | 2 | 3 | 4;

export interface Card {
  id: number;
  /** Stable cross-device identity (UUIDv4); the numeric id stays the IndexedDB key. */
  uid: string;
  /** Local revision, increments on every local mutation (sync conflict detection). */
  rev: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  noteId: number;
  deckId: number;
  /** Template index (standard notetypes) or cloze number - 1. */
  ord: number;
  state: CardState;
  /**
   * Meaning depends on state, as in Anki:
   * New: queue position. Learning/Relearning: due timestamp (ms). Review: day number.
   * While gathered into a filtered deck (odid/odue set, not yet answered
   * there): the presentation position, -100000 + index, as in Anki (#179).
   */
  due: number;
  /** Current interval in days (review cards; kept through relearning). */
  ivl: number;
  /** SM-2 ease factor, e.g. 2.5. 0 until the card first graduates. */
  ease: number;
  reps: number;
  lapses: number;
  /** Index of the current (re)learning step. */
  step: number;
  /** FSRS memory state. */
  stability?: number;
  difficulty?: number;
  /** Timestamp (ms) of the last rating. */
  lastReview?: number;
  suspended: boolean;
  /** 0 = not buried, 1 = buried by the scheduler (siblings), 2 = buried by the user. */
  buried: 0 | 1 | 2;
  /** Day on which the card was buried; it is unburied when the day rolls over. */
  buriedDay?: number;
  /** 0 = none, 1 red, 2 orange, 3 green, 4 blue, 5 pink, 6 turquoise, 7 purple. */
  flag: number;
  /** Home deck while the card sits in a filtered deck. */
  odid?: number;
  /** Original due while in a filtered deck. */
  odue?: number;
  mod: number;
}

export interface Note {
  id: number;
  /** Stable cross-device identity (UUIDv4); the numeric id stays the IndexedDB key. */
  uid: string;
  /** Local revision, increments on every local mutation (sync conflict detection). */
  rev: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  guid: string;
  notetypeId: number;
  fields: string[];
  tags: string[];
  mod: number;
}

export interface CardTemplate {
  name: string;
  qfmt: string;
  afmt: string;
}

export interface Notetype {
  id: number;
  /** Stable cross-device identity (UUIDv4); the numeric id stays the IndexedDB key. */
  uid: string;
  /** Local revision, increments on every local mutation (sync conflict detection). */
  rev: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  name: string;
  kind: 'standard' | 'cloze';
  fields: string[];
  templates: CardTemplate[];
  css: string;
  sortField: number;
  /**
   * Anki `StockNotetype.OriginalStockKind` when the note type derives
   * from a stock type (6 = Image Occlusion). Anki's editor keys its
   * image-occlusion mask editor off this value, so it is preserved on
   * import and written back on export.
   */
  originalStockKind?: number;
  /**
   * Anki field tags by field position (null = untagged). Image
   * Occlusion fields are tagged Occlusion 0, Image 1, Header 2,
   * Back Extra 3, Comments 4; the tag, not the name or position, is
   * the field's identity when fields are renamed or reordered.
   */
  fieldTags?: (number | null)[];
  mod: number;
}

export type FilteredOrder =
  | 'random'
  | 'due'
  | 'added'
  | 'ivlAsc'
  | 'ivlDesc'
  | 'lapses'
  | 'retrievability';

export interface FilteredSpec {
  search: string;
  limit: number;
  order: FilteredOrder;
  reschedule: boolean;
}

export interface DeckToday {
  day: number;
  newDone: number;
  revDone: number;
  /** Extra allowance granted through Custom Study for this day. */
  newExtra: number;
  revExtra: number;
}

export interface Deck {
  id: number;
  /** Stable cross-device identity (UUIDv4); the numeric id stays the IndexedDB key. */
  uid: string;
  /** Local revision, increments on every local mutation (sync conflict detection). */
  rev: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  /** Hierarchical name with `::` separators. */
  name: string;
  configId: number;
  /** Deck colour, one of the new-deck sheet swatches. Unset decks use the
   * colour derived from the id (deckColor), so old decks keep their look. */
  color?: string;
  /**
   * Deck-specific desired-retention override as a fraction (Anki
   * `Deck.Normal.desired_retention`, proto field 10; schema-11 JSON
   * carries it as an integer percent). Absent inherits the preset's
   * `desiredRetention`; answering uses the home deck's override first,
   * as Anki's `effective_desired_retention` does (#183). Filtered decks
   * never carry one: their cards schedule by the home deck.
   */
  desiredRetention?: number;
  description?: string;
  collapsed?: boolean;
  dyn?: FilteredSpec;
  today?: DeckToday;
  mod: number;
}

export type NewMix = 'mix' | 'after' | 'before';
/** Anki ReviewMix enum values: mix 0, after 1, before 2. */
export const NEW_MIX_BY_ANKI: readonly NewMix[] = ['mix', 'after', 'before'];
/** Anki `NewCardSortOrder` (#181): how gathered new cards are ordered for presentation. */
export type NewSort = 'template' | 'none' | 'templateRandom' | 'randomNoteTemplate' | 'randomCard';
/** Anki `NewCardGatherPriority` (#181): how new cards are gathered across decks. */
export type NewGather =
  | 'deck'
  | 'deckRandomNotes'
  | 'lowestPosition'
  | 'highestPosition'
  | 'randomNotes'
  | 'randomCards';
/** Anki `ReviewCardOrder` (#181); 'due' is Anki's Day order, the default. */
export type ReviewSort =
  | 'due'
  | 'dayDeck'
  | 'deckDay'
  | 'ivlAsc'
  | 'ivlDesc'
  | 'easeAsc'
  | 'easeDesc'
  | 'retrievabilityAsc'
  | 'retrievabilityDesc'
  | 'relativeOverdueness'
  | 'random'
  | 'added'
  | 'reverseAdded';
/** Anki NewCardSortOrder enum values, by number (#181). */
export const NEW_SORT_BY_ANKI: readonly NewSort[] = [
  'template',
  'none',
  'templateRandom',
  'randomNoteTemplate',
  'randomCard',
];
/** Anki NewCardGatherPriority enum values, by number (#181). */
export const NEW_GATHER_BY_ANKI: readonly NewGather[] = [
  'deck',
  'lowestPosition',
  'highestPosition',
  'randomNotes',
  'randomCards',
  'deckRandomNotes',
];
/** Anki ReviewCardOrder enum values, by number (#181). */
export const REVIEW_SORT_BY_ANKI: readonly ReviewSort[] = [
  'due',
  'dayDeck',
  'deckDay',
  'ivlAsc',
  'ivlDesc',
  'easeAsc',
  'easeDesc',
  'retrievabilityAsc',
  'random',
  'added',
  'reverseAdded',
  'retrievabilityDesc',
  'relativeOverdueness',
];
export type LeechAction = 'suspend' | 'tag';

export interface DeckConfig {
  id: number;
  /** Stable cross-device identity (UUIDv4); the numeric id stays the IndexedDB key. */
  uid: string;
  /** Local revision, increments on every local mutation (sync conflict detection). */
  rev: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  name: string;
  newPerDay: number;
  revPerDay: number;
  /** Learning steps in minutes. */
  learnSteps: number[];
  relearnSteps: number[];
  graduatingIvl: number;
  easyIvl: number;
  startingEase: number;
  easyBonus: number;
  hardFactor: number;
  ivlModifier: number;
  maxIvl: number;
  /** Multiplier applied to the interval on a lapse (SM-2). */
  lapseMult: number;
  minIvl: number;
  leechThreshold: number;
  leechAction: LeechAction;
  buryNew: boolean;
  buryReview: boolean;
  buryInterday: boolean;
  /** Anki new-card insertion order: sequential positions, or a random position per note. */
  newOrder: 'due' | 'random';
  /**
   * How new cards are gathered across this deck and its subdecks when this
   * deck is studied (Anki gather priority). Absent reads as 'deck', the
   * Anki default; the legacy stored value 'random' reads as 'randomCards',
   * which is what the exporter always wrote for it.
   */
  newGather?: NewGather | 'random';
  /**
   * How gathered new cards are sorted for presentation (Anki sort order).
   * Absent reads as 'template', the Anki default (#181): all first-template
   * cards before second-template cards, gather order preserved within a
   * template. Stored presets are not rewritten; the default applies at read.
   */
  newSort?: NewSort;
  /** Review order when this deck is studied (Anki review order). Absent reads as 'due'. */
  reviewSort?: ReviewSort;
  newMix: NewMix;
  /** How day-learning mixes with reviews. Absent reads as 'mix', the Anki default. */
  interdayMix?: NewMix;
  desiredRetention: number;
  /**
   * Retention Anki assumes for the card's history when deriving an FSRS memory state from
   * SM-2 data (`memory_state_from_sm2`), as opposed to `desiredRetention`, which drives
   * future intervals. Anki's deck config default is 0.9 (`historical_retention`). Stored
   * configs predating this field read as undefined and fall back to 0.9 at the call sites.
   */
  historicalRetention: number;
  /**
   * Easy days for the load balancer, Monday first: 1 = normal,
   * 0.5 = reduced, 0 = minimum (Anki `easy_days_percentages`).
   * Absent on configs stored before #176; reads as all normal.
   */
  easyDays?: number[];
  /**
   * Optimizer cutoff (Anki `ignore_revlogs_before_date`): reviews before
   * this local date (YYYY-MM-DD) are excluded from parameter fitting.
   * Absent means the full history is used.
   */
  ignoreReviewsBefore?: string;
  /** FSRS weights; empty means use the defaults. */
  fsrsParams: number[];
  mod: number;
}

export const enum RevlogType {
  Learn = 0,
  Review = 1,
  Relearn = 2,
  Filtered = 3,
  Manual = 4,
}

export interface Revlog {
  /** Timestamp-derived local IndexedDB key; not a cross-device ordering key. */
  id: number;
  /** Original review wall-clock timestamp, preserved independently of the local key. */
  occurredAt?: number;
  /**
   * Stable identity of the review event (UUIDv4, generated before the local
   * mutation is applied). Pre-event rows carry `legacy-<id>`. This — not the
   * numeric id — is the cross-device dedup key for a review event.
   */
  eventId: string;
  /** Device that recorded the event (persistent per-device UUID, see Collection.deviceId). */
  deviceId?: string;
  /** Per-device monotonic sequence of the event (see Collection.deviceSequence). */
  deviceSequence?: number;
  /** Record schema version (SCHEMA_VERSION). */
  v: number;
  cardId: number;
  /** 1-4, or 0 for manual changes (forget, set due). */
  ease: 0 | Rating;
  /** New interval: positive days, negative seconds (learning). */
  ivl: number;
  lastIvl: number;
  /** Ease factor * 1000 (SM-2), or shifted FSRS difficulty * 1000 after the review: ((D-1)/9 + 0.1) * 1000, range 100-1100. */
  factor: number;
  /** Milliseconds spent answering. */
  time: number;
  type: RevlogType;
  stability?: number;
  difficulty?: number;
}

/** Immutable review intent plus its local result cache and delivery state. */
export interface ReviewEvent {
  v: 1 | 2 | 3;
  eventId: string;
  kind: 'review' | 'manual';
  cardUid: string;
  deckUid: string;
  deviceId: string;
  deviceSequence: number;
  /**
   * Lamport timestamp: the causal ordering key (FIREBASE_SYNC_DESIGN.md §6.0).
   * One Lamport clock per account, persisted in meta: ticked on every local
   * event, advanced past every pulled event. Canonical replay order is
   * (lamport, deviceId, eventId). Wall-clock `occurredAt` is never the
   * ordering key: clocks skew, and an event created after observing another
   * must sort after it even when its wall clock reads earlier.
   */
  lamport: number;
  occurredAt: number;
  baseRev: number;
  baseState: Card;
  rating: 0 | Rating;
  timeMs: number;
  sched: {
    now: number;
    today: number;
    rolloverHour: number;
    conf: DeckConfig;
    scheduler: SchedulerKind;
    fuzz: boolean;
    fuzzSeed: string;
    /** Memory reconstructed from prior history when the base card has no stored FSRS state. */
    baseMemoryState?: { stability: number; difficulty: number } | null;
    /** Version-1 compatibility; converted to baseMemoryState during collection load. */
    revlogs?: Revlog[];
    /**
     * Scheduler implementation that produced this event, e.g.
     * "fsrs-6/candidate-1" (FIREBASE_SYNC_DESIGN.md §6.4). Replay refuses
     * events from versions outside SUPPORTED_SCHED_VERSIONS. Optional on
     * events written before pinning; the migration fills it from `scheduler`.
     */
    schedVersion?: string;
    /** Elapsed days used for this computation — pinned, never recomputed (§6.4). */
    elapsedDays?: number;
    /**
     * Due-based elapsed days for the SM-2 early/late branch and revlog
     * kind (#174) — pinned like `elapsedDays`. Absent on events written
     * before candidate-7; migration fills it from the base state.
     */
    dueElapsedDays?: number;
    /** Reps at answer time — the fuzz-seed input, pinned (§6.4). */
    seedReps?: number;
    /**
     * Load-balancer inputs at answer time (#176), pinned like the other
     * scheduler inputs: the answering preset's due counts by day offset
     * from `today` (index 0 = today, 99 entries), plus the due-day
     * offsets of the card's note when sibling dispersion applied.
     * Absent when the balancer was off or the event predates it; replay
     * then draws uniform fuzz, as the originating build did.
     */
    loadBalancer?: { counts: number[]; siblingDays?: number[] };
  } | null;
  manual?:
    | { action: 'forget'; resetCounts: boolean; newPosition: number }
    | { action: 'setDueDate'; dueDay: number; interval: number; ease: number }
    | { action: 'delete' }
    | { action: 'patch'; patch: { [K in keyof Pick<Card, 'state' | 'due' | 'ivl' | 'ease' | 'reps' | 'lapses' | 'step' | 'stability' | 'difficulty' | 'lastReview' | 'suspended' | 'buried' | 'buriedDay' | 'flag'>]?: Pick<Card, K>[K] | null }; undoOfEventId?: string };
  result: {
    card: Card;
    revlog?: Revlog;
    /** Whether this review crossed the configured leech threshold. */
    leech?: boolean;
    /** The scheduler version that produced this cached result (§6.4). */
    schedVersion?: string;
  };
  delivery: 'pending' | 'acked';
}

/**
 * A same-field note conflict (FIREBASE_SYNC_DESIGN.md §11): two devices
 * edited the same field differently. The local value is kept; the record
 * carries both values verbatim for a later resolution UI. No resolution UI
 * exists yet (issue #34 records, it does not resolve).
 */
export interface SyncConflict {
  id: string;
  store: 'notes' | 'decks' | 'configs' | 'notetypes';
  uid: string;
  /** e.g. `fields[0]`, `tags:leech`, or `notetypeId`. */
  field: string;
  localValue: unknown;
  remoteValue: unknown;
  localDevice: string;
  remoteDevice: string;
  localOccurredAt: number;
  remoteOccurredAt: number;
  status: 'open' | 'resolved';
  createdAt: number;
}

export type SchedulerKind = 'fsrs' | 'sm2';
export type Theme = 'system' | 'light' | 'dark';
export type GestureAction =
  | 'none'
  | 'showAnswer'
  | 'again'
  | 'hard'
  | 'good'
  | 'easy'
  | 'undo'
  | 'bury'
  | 'suspend'
  | 'mark'
  | 'flag'
  | 'edit'
  | 'info'
  | 'replay';

export interface Settings {
  scheduler: SchedulerKind;
  rolloverHour: number;
  learnAheadMins: number;
  theme: Theme;
  fontScale: number;
  showIntervals: boolean;
  showRemaining: boolean;
  fuzz: boolean;
  /**
   * Load balancer (#176): review fuzz picks a weighted day that levels
   * daily workload instead of drawing uniformly, as in Anki
   * (`load_balancer_enabled`, on by default there and here). Only
   * applies while `fuzz` is on.
   */
  loadBalancer: boolean;
  /** Tap zones: left / center / right third of the card area, before and after the answer is shown. */
  tapQuestion: { left: GestureAction; center: GestureAction; right: GestureAction };
  tapAnswer: { left: GestureAction; center: GestureAction; right: GestureAction };
  swipe: { left: GestureAction; right: GestureAction; up: GestureAction; down: GestureAction };
  currentDeckId?: number;
  /** Ask to rate with the review limit shared with new cards (Anki v3 default). */
  newIgnoresReviewLimit: boolean;
  /** First-use tutorial has been shown (or skipped). */
  tutorialSeen: boolean;
  /**
   * First-run onboarding panel (#315) is done: the sample deck was added
   * or the panel was dismissed. Once true it never shows again, even if
   * the collection is emptied later.
   */
  onboardingDismissed: boolean;
  /**
   * Play each card's audio as it appears: recorded audio, template
   * text-to-speech, and spoken Spanish. Off by default; the Listen
   * button on the card plays on demand either way.
   */
  autoplayAudio: boolean;
  /**
   * Simple mode: the settings surface shows only the essentials (new cards per
   * day, appearance, import/export) and hides the advanced sections behind one
   * Advanced switch. On by default for everyone, including existing profiles;
   * turning it off reveals the full settings.
   */
  simpleMode: boolean;
}

export const FLAG_COLORS = ['', '#e5484d', '#f76b15', '#30a46c', '#3e63dd', '#d6409f', '#12a594', '#8e4ec6'];
export const FLAG_NAMES = ['No flag', 'Red', 'Orange', 'Green', 'Blue', 'Pink', 'Turquoise', 'Purple'];
