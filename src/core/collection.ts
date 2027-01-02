import {
  type Card,
  CardState,
  type Deck,
  type DeckConfig,
  type FilteredSpec,
  type NewGather,
  type NewMix,
  type Note,
  type Notetype,
  type Rating,
  type Revlog,
  type ReviewEvent,
  RevlogType,
  SCHEMA_VERSION,
  type Settings,
  type SyncConflict,
  newUuid,
} from './types';
import { mergeNoteFields, type NoteMergeBase } from './noteMerge';
import {
  defaultFirestoreSyncState,
  loadFirestoreSyncState,
  loadSyncConflicts,
  type FirestoreSyncState,
} from '../sync/firestoreState';
import { STORES, type Persistence, type StoreName } from './db';
import { dayOf, dayStart } from './time';
import { DEFAULT_CONFIG, LEGACY_SCHED_VERSIONS, LOAD_BALANCE_DAYS, nextStates, SCHED_VERSIONS, type LoadBalancerSnapshot, type Outcome, type SchedContext, elapsedDays, dueElapsedDays, currentMemory, memoryFromRevlog } from './scheduler';
import {
  blankNotetype,
  builtinNotetypes,
  currentBuiltinIoTemplate,
  hasPreviousBuiltinIoTemplate,
  isBuiltinNotetype,
  PREVIOUS_IO_TEMPLATE_FINGERPRINT,
} from './notetypes';
import { cardOrdinals, stripFieldReferences } from './template';
import { isImageOcclusionNotetype } from './imageOcclusion';
import { compileNoteSearch, compileSearch, type SearchEnv } from './search';
import { difficultyShifted, intervalFor, memoryFromSm2, normalizeWeights, retrievability } from './fsrs';
import { ReplayBaseConflictError, compensatedEventIds, replayReviewEvents, type ReplayResult } from './replay';
import { orderByDeviceStream, orderByLamport } from './event-order';

export const DEFAULT_DECK_ID = 1;
export const DEFAULT_CONFIG_ID = 1;
/**
 * Deterministic sync identities for the built-in Default deck and config,
 * like the built-in notetypes: every device mints the same uid, so a fresh
 * device's first push upserts the one server document instead of creating
 * a duplicate Default deck/config per device (#244). Accounts whose
 * Default records predate this (random uid on the server) are adopted on
 * the first pull instead; see FirestoreSyncClient.pushRecords.
 */
export const DEFAULT_DECK_UID = 'builtin-deck-1';
export const DEFAULT_CONFIG_UID = 'builtin-config-1';

/** Undo window for a deck delete (ms): matches the toast action lifetime (5.2s, redesign spec section 9). */
export const DELETE_UNDO_MS = 5200;

/**
 * A deck delete waiting out its Undo window (#125). Phase 1 removes the
 * deck, its cards and orphaned notes from the live maps but records no
 * delete events and journals nothing, so an Undo restores the snapshot
 * with no sync side effects. Phase 2 (expiry, or the next load after the
 * app was closed mid-window) records the same manual 'delete' events and
 * journal entries an immediate delete would have. Persisted in meta
 * `pendingDeckDeletes` so a kill during the window cannot lose the
 * delete — or resurrect the deck.
 */
export interface PendingDeckDelete {
  deckId: number;
  /** clock() at confirm time; the delete events carry this as occurredAt. */
  deletedAt: number;
  /** Deck subtree snapshot (target plus descendants), pre-delete state. */
  decks: Deck[];
  /** Subtree cards, pre-delete state (before a filtered deck's cards return home). */
  cards: Card[];
  /** Notes of the subtree cards, pre-delete state. */
  notes: Note[];
  /**
   * Cards owned by the subtree but claimed by a filtered deck outside it
   * (odid in the subtree, deckId outside, #135). They stay live in that
   * deck during the window — only the snapshot is taken at begin — and are
   * deleted at finalize unless the user re-homed them meanwhile, or
   * restored to the filtered deck at cancel.
   */
  claimedCards: Card[];
  /** Cards actually deleted (those in non-dyn decks); the rest returned home. */
  deletedCardIds: number[];
  /** Notes orphaned by the delete. */
  orphanedNoteIds: number[];
}


export const DEFAULT_SETTINGS: Settings = {
  scheduler: 'fsrs',
  rolloverHour: 4,
  // Learn ahead is OFF by default (redesign PR 4, #110): with nothing due,
  // study ends in the "Done for now" state with the next review time
  // instead of silently re-showing a just-graded learning card. Users who
  // explicitly set a value keep it — settings are stored as a partial over
  // these defaults, so only the unset default changes.
  learnAheadMins: 0,
  theme: 'system',
  fontScale: 1,
  showIntervals: true,
  showRemaining: true,
  fuzz: true,
  loadBalancer: true,
  tapQuestion: { left: 'showAnswer', center: 'showAnswer', right: 'showAnswer' },
  tapAnswer: { left: 'none', center: 'none', right: 'none' },
  swipe: { left: 'again', right: 'good', up: 'easy', down: 'hard' },
  newIgnoresReviewLimit: false,
  tutorialSeen: false,
  onboardingDismissed: false,
  simpleMode: true,
  autoplayAudio: false,
};

export interface Counts {
  new: number;
  learn: number;
  review: number;
}

export interface DeckNode {
  deck: Deck;
  /** Last component of the name. */
  label: string;
  depth: number;
  children: DeckNode[];
  /**
   * This deck's share of today's queue as gathered from the root deck:
   * the root's daily limits cap the total and each subdeck's limits cap
   * what is drawn from it (as in Anki when studying the parent), and the
   * gathered cards are partitioned by home deck. A parent's counts are
   * its own cards plus its children's, so rows add up to the parent
   * instead of every subdeck claiming the full daily limit (#282).
   */
  counts: Counts;
  /**
   * What studying this deck on its own yields today. As in Anki by
   * default, a parent deck's limits do not apply when a subdeck is
   * studied directly, so this can exceed the deck's share above.
   */
  studyCounts: Counts;
  total: number;
}

export type QueueKind = 'new' | 'learn' | 'review';

export interface StudySession {
  deckId: number;
  answered: number;
  /** Graded Good or Easy: recalled, for the finished-state stats. */
  recalled: number;
  lastCardId?: number;
  /** Preview-mode (non-rescheduling filtered deck) cards held back until the timestamp. */
  previewHold: Map<number, number>;
  /**
   * Preview-descendant cards already served in this session and
   * returned home unrescheduled (#181). Gathering recurses into a
   * filtered subdeck, so such a card is in the parent queue; once its
   * preview answer returns it home due today (or still new, or
   * day-learning due today), eligibility re-derived from the card
   * alone would serve it again, that time rescheduling. The preview
   * serve is the one serve for this cached queue, as Anki's queue
   * entries are consumed when answered; the set clears when the
   * queue is rebuilt, when the home card is gathered afresh.
   */
  previewReturned: Set<number>;
  startedAt: number;
  /**
   * The cached main queue (#181), built once from the gathered new,
   * review, and day-learning lists with Anki's intersperser spacing
   * fixed at build time, then served in order. Entries are peeked, not
   * popped: an entry leaves the head only when its card is answered or
   * stops being eligible (buried, suspended, deleted), so replacement
   * cards freed by answer-time sibling burying do not enter mid-session,
   * as in Anki. Rebuilt when the day rolls over or a non-answer
   * operation bumps the collection's queue generation (custom study,
   * unbury, filtered rebuild, undo, a remote sync apply, ...).
   * Intraday (re)learning is not in here; it is served fresh when due,
   * which is how answered learning cards re-enter.
   */
  queue?: {
    generation: number;
    day: number;
    entries: { id: number; queue: QueueKind }[];
    index: number;
  };
}

export type NextCard =
  | { kind: 'card'; card: Card; queue: 'new' | 'learn' | 'review' }
  | { kind: 'wait'; until: number }
  | { kind: 'done' };

interface Gathered {
  /** New cards in presentation order (the preset's new-card sort, #181). */
  news: Card[];
  /**
   * The same new cards in gather order. Daily-limit selection and
   * sibling-bury registration run in gather order, as in Anki, where
   * gathering applies limits before `sort_new` orders the survivors;
   * a parent deck likewise selects from its children's gather order.
   */
  newsGather: Card[];
  /** Due reviews in the preset's review order, gathered against the review limit. */
  reviews: Card[];
  /** Intraday (re)learning due before day-end; served when due. */
  learn: Card[];
  /**
   * Day-learning that survived the review limit, in review order. In a
   * filtered deck these cards sit inside `reviews` instead (one queue in
   * rebuild position order, #179) and this is that subset.
   */
  dayLearn: Card[];
}

interface UndoEntry {
  label: string;
  /** store -> key -> previous value (undefined = did not exist). */
  before: Map<StoreName, Map<IDBValidKey, unknown>>;
  /** Card answered, so the study screen can show it again. */
  cardId?: number;
  /** In-flight answer intent key; undoing the answer frees the tap to be re-answered. */
  intentKey?: string;
  /**
   * Set by a nested operation that deleted cards (#217 reconciliation):
   * the outer transaction must not become undoable, however it was
   * opened, because undo cannot restore a deleted card.
   */
  nonUndoable?: boolean;
}

type Listener = () => void;

const CLONE = <T>(v: T): T => structuredClone(v);

/**
 * An import (or a backup replace) was started while another import,
 * replace, or transaction already owns the collection (#272). The
 * message is plain language: the Import screen shows it as the cause,
 * with the nothing-imported outcome added there. Rejecting is what
 * keeps atomicity honest — a second import running inside the first
 * one's snapshot/flush hold could report success for writes the first
 * import's rollback then discards, or have its partial state persisted
 * by the first import's commit.
 */
export class ImportInProgressError extends Error {
  constructor(
    message = 'Another import is already in progress. Wait for it to finish, then try again.',
  ) {
    super(message);
    this.name = 'ImportInProgressError';
  }
}

/**
 * True when a deck write changes nothing but the local `today` counters.
 * `today` never reaches the wire (recordToWire strips it; the counts are
 * derived from the event log, and custom-study extras are this device's
 * allowance for the day), so such a write is local bookkeeping, not a deck
 * edit: it must neither bump `rev` nor journal at normal priority. Either
 * would let merely studying a Default card before the first sync defeat
 * the pristine-Default suppression and overwrite or duplicate the
 * account's Default deck (#244). Detecting it here, at the one write
 * path, covers every caller: answer(), reconcileTodayCounters(),
 * extendLimits(), and the undo restore of any of those.
 */
function isTodayOnlyDeckWrite(prev: Deck, next: Deck): boolean {
  const { today: _prevToday, ...prevRest } = prev;
  const { today: _nextToday, ...nextRest } = next;
  return JSON.stringify(prevRest) === JSON.stringify(nextRest);
}

/**
 * FNV-1a 64-bit over the little-endian bytes of each value, as Anki's
 * `FnvHasher` writes i64s (queue/builder/sorting.rs, storage fnvhash).
 * Returned as an unsigned BigInt; Anki's SQL `fnvhash` casts the same
 * bits to a signed i64, which orders differently, so callers pick.
 */
export function fnvHash(values: readonly number[]): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const value of values) {
    let v = BigInt(Math.trunc(value)) & mask;
    for (let i = 0; i < 8; i++) {
      hash = ((hash ^ (v & 0xffn)) * prime) & mask;
      v >>= 8n;
    }
  }
  return hash;
}

/** `fnvHash` read as Anki's signed SQL result, for ORDER BY parity. */
function fnvHashSigned(values: readonly number[]): bigint {
  const h = fnvHash(values);
  return h >= 0x8000000000000000n ? h - 0x10000000000000000n : h;
}

function cmpBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Anki's intersperser (queue/builder/intersperser.rs): evenly mixes two
 * lists with the ratio fixed at build time, `(one + 1) / (two + 1)` in
 * float32. The longer list leads; spacing is distributed between the
 * shorter list's elements and both ends, so 10 reviews + 1 new puts the
 * new card after 5 reviews, not last (#181; the issue's "about 6").
 */
export function intersperse<T>(one: readonly T[], two: readonly T[]): T[] {
  const ratio = Math.fround((one.length + 1) / (two.length + 1));
  const out: T[] = [];
  let i = 0;
  let j = 0;
  while (i < one.length || j < two.length) {
    if (i < one.length && j < two.length) {
      const relative = Math.fround((j + 1) * ratio);
      if (relative < i + 1) out.push(two[j++]);
      else out.push(one[i++]);
    } else if (i < one.length) out.push(one[i++]);
    else out.push(two[j++]);
  }
  return out;
}

/** Merges two main-queue lists under a mix mode (Anki `ReviewMix`). */
function mergeMix<T>(reviews: readonly T[], other: readonly T[], mode: NewMix): T[] {
  if (mode === 'before') return [...other, ...reviews];
  if (mode === 'after') return [...reviews, ...other];
  return intersperse(reviews, other);
}

/** The gather priority a stored preset reads as (#181); legacy 'random' was exported as random cards. */
function newGatherOf(conf: DeckConfig): NewGather {
  const g = conf.newGather ?? 'deck';
  return g === 'random' ? 'randomCards' : g;
}

export class Collection {
  cards = new Map<number, Card>();
  notes = new Map<number, Note>();
  notetypes = new Map<number, Notetype>();
  decks = new Map<number, Deck>();
  configs = new Map<number, DeckConfig>();
  revlog = new Map<number, Revlog>();
  /** Immutable local review log; pending events are also the future sync outbox. */
  events = new Map<string, ReviewEvent>();
  settings: Settings = CLONE(DEFAULT_SETTINGS);
  mediaNames = new Set<string>();

  private revlogByCard = new Map<number, Revlog[]>();
  private cardsByNote = new Map<number, number[]>();
  private cardsByDeck: Map<number, Card[]> | null = null;
  /** Load-balancer due counts by preset and sibling days by note (#176); rebuilt lazily, dropped on card/deck changes. */
  /**
   * Bumped by operations that should rebuild a study session's cached
   * main queue (#181): every transaction except answering a card (and
   * mark/flag/collapse, which do not change queue membership), plus
   * undo and remote applies. Anki likewise clears its study queues on
   * operations other than card answers.
   */
  private queueGeneration = 0;
  private loadBalancerCache: {
    today: number;
    countsByConfig: Map<number, number[]>;
    siblingDaysByNote: Map<number, number[]>;
  } | null = null;
  private puts = new Map<StoreName, Map<IDBValidKey, unknown>>();
  private dels = new Map<StoreName, Set<IDBValidKey>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  /**
   * Depth of importAtomically() calls in progress (#272); a backup
   * replace holds it across staging and commit (replaceAtomically),
   * so an import and a replace can never interleave in either
   * direction. While it is held, scheduled
   * and external flushes are held and listener emits are deferred, so
   * no partial import can persist, sync, or render before the import
   * commits as one write — or rolls back entirely. A second import or
   * replace starting while it is held is rejected outright
   * (ImportInProgressError), never run inside the first one's unit:
   * the Import screen's busy flag is component state and does not
   * survive navigating away and back.
   */
  private importDepth = 0;
  /**
   * Bumped every time an import or backup replace starts (#272). Sync
   * captures it at the start of a run and compares at phase boundaries:
   * a point-in-time isImporting check misses an import that starts and
   * finishes during one phase (a snapshot-guard pull, a sweep page),
   * and the run would then act on state gathered across the import —
   * guard deletions over a live set that predates the imported
   * records, a partial sweep marked done, an idle status over a
   * skipped pull page. The counter makes the interruption sticky.
   */
  private importGenerationCount = 0;
  /** True only for importAtomically's own commit flush (and replaceWith's flushes). */
  private importCommitting = false;
  private emitDeferred = false;
  /** Last flush failure, if any; cleared by the next successful flush. The UI reads this to explain a failed save. */
  lastFlushError: Error | null = null;
  private flushErrorListeners = new Set<(err: Error) => void>();
  private listeners = new Set<Listener>();
  private op: UndoEntry | null = null;
  undoStack: UndoEntry[] = [];
  private lastId = 0;
  /** Persistent per-device UUID (IndexedDB meta `device`); survives sign-out. */
  deviceId = '';
  /** Per-device monotonic event counter (IndexedDB meta `deviceSequence`). */
  deviceSequence = 0;
  /**
   * Lamport clock (IndexedDB meta `lamport`, per account). Ticked on every
   * local event, advanced past every pulled event (design §6.0). Survives
   * restart and sign-out; it is never reset while events exist.
   */
  lamport = 0;
  /** Answered tap intents (`${cardId}:${intentId}`) -> eventId; a re-fired tap reuses its event. */
  private answeredIntents = new Map<string, string>();
  version = 0;
  /** Local changes not yet pushed to the sync server: `${store}:${id}` -> change time. */
  syncJournal = new Map<string, number>();
  /**
   * Firestore sync state (issue #34, design §9): per-collection pull
   * cursors, the per-device completeness vector, tombstones, note merge
   * bases, and quarantined ops. Persisted in meta `firestoreSyncState`.
   */
  firestoreSyncState: FirestoreSyncState = defaultFirestoreSyncState();
  /** Open same-field conflicts recorded by the Firestore pull (§11). */
  syncConflicts: SyncConflict[] = [];
  /**
   * Per-field merge bases for notes (§11): the last snapshot both sides
   * are known to share. Persisted in meta `noteBases`. The base is
   * captured at edit time (see put): the pre-edit snapshot is the common
   * ancestor of the local edit and any concurrent remote edit, which no
   * push/pull-time snapshot can recover for a note that was never synced.
   * It advances only on a wholesale pull or when a merged snapshot is
   * acked on push (FirestoreSyncClient).
   */
  noteBases = new Map<string, NoteMergeBase>();
  /**
   * Uids of locally deleted rows (`${store}:${numericId}` -> uid), stashed
   * at deletion time so the sync engine can address the server doc and its
   * tombstone after the row is gone. Persisted in meta `deletedUids`.
   */
  private deletedUids = new Map<string, string>();
  /**
   * Deck deletes inside their Undo window (#125): deck id -> snapshot.
   * Persisted in meta `pendingDeckDeletes`; timers live only in memory and
   * are re-armed by finalizing on load instead.
   */
  private pendingDeckDeletes = new Map<number, PendingDeckDelete>();
  private pendingDeckDeleteTimers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Card UIDs whose replay is frozen by an event with an unsupported scheduler version (local-only, re-derived whenever the card's events replay). */
  schedVersionBlockedCards = new Set<string>();
  private applyingRemote = false;
  /** When set, journal entries get this timestamp instead of the current time. */
  private journalAt: number | undefined;
  /** Overridable clock for tests. */
  clock: () => number = () => Date.now();
  /**
   * Fingerprint of the previous built-in Image Occlusion template,
   * matched by migratePreviousBuiltinIoTemplate. Overridable for
   * tests, which cannot embed the previous template text.
   */
  previousIoTemplateFingerprint = PREVIOUS_IO_TEMPLATE_FINGERPRINT;

  constructor(private persistence: Persistence) {}

  // ---------- lifecycle ----------

  async load() {
    this.queueGeneration++;
    const all = await this.persistence.loadAll();
    this.cards.clear();
    this.notes.clear();
    this.notetypes.clear();
    this.decks.clear();
    this.configs.clear();
    this.revlog.clear();
    this.events.clear();
    for (const c of all.cards as Card[]) this.cards.set(c.id, c);
    for (const n of all.notes as Note[]) this.notes.set(n.id, n);
    for (const n of all.notetypes as Notetype[]) this.notetypes.set(n.id, n);
    for (const d of all.decks as Deck[]) this.decks.set(d.id, d);
    for (const c of all.configs as DeckConfig[]) this.configs.set(c.id, c);
    for (const r of all.revlog as Revlog[]) this.revlog.set(r.id, r);
    for (const rawEvent of all.events as ReviewEvent[]) {
      const event = this.migrateReviewEvent(rawEvent);
      this.events.set(event.eventId, event);
      if (JSON.stringify(event) !== JSON.stringify(rawEvent)) this.queuePut('events', event.eventId, event);
    }
    this.reseedLastId();
    this.migrateIdentity();
    this.dedupeRevlog();
    const meta = all.meta as { key: string; value: unknown }[];
    const s = meta.find((m) => m.key === 'settings');
    this.settings = { ...CLONE(DEFAULT_SETTINGS), ...((s?.value as Partial<Settings>) ?? {}) };
    // One-time migration (#110 follow-up to redesign PR 4): Learn ahead's
    // default changed from 20 to 0, but profiles that ever saved settings
    // have the old default 20 baked into storage (saveSettings persists the
    // full object), and the stored value overrides the new code default on
    // load — so existing profiles still showed the switch ON. A stored
    // exactly-20 is overwhelmingly the inherited old default, so reset it
    // to 0 once, keyed by a flag so the migration runs once per profile.
    // Any other stored value (e.g. 45) is a deliberate choice and survives
    // untouched, and a 20 set deliberately after the migration also survives
    // because the flag is already set. Re-enabling is one tap on the switch,
    // which restores the last non-zero value (20).
    let migratedLearnAhead = false;
    if (!meta.find((m) => m.key === 'learnAheadDefaultMigrated')) {
      if (this.settings.learnAheadMins === 20) {
        this.settings = { ...this.settings, learnAheadMins: 0 };
        this.queuePut('meta', 'settings', { key: 'settings', value: this.settings });
        migratedLearnAhead = true;
      }
      this.queuePut('meta', 'learnAheadDefaultMigrated', { key: 'learnAheadDefaultMigrated', value: 1 });
    }
    const journal = meta.find((m) => m.key === 'syncJournal')?.value as [string, number][] | undefined;
    this.syncJournal = new Map(journal ?? []);
    // Journal the migrated settings after syncJournal is loaded from meta so the
    // reload above doesn't wipe the entry and sync pushes/preserves the 0 (#130).
    if (migratedLearnAhead) this.journal('settings', 'settings');
    this.firestoreSyncState = loadFirestoreSyncState(meta.find((m) => m.key === 'firestoreSyncState')?.value);
    this.syncConflicts = loadSyncConflicts(meta.find((m) => m.key === 'syncConflicts')?.value);
    const bases = meta.find((m) => m.key === 'noteBases')?.value as [string, NoteMergeBase][] | undefined;
    this.noteBases = new Map(bases ?? []);
    const deleted = meta.find((m) => m.key === 'deletedUids')?.value as [string, string][] | undefined;
    this.deletedUids = new Map(deleted ?? []);
    const dev = meta.find((m) => m.key === 'device')?.value as { deviceId?: string } | undefined;
    this.deviceId = dev?.deviceId ?? newUuid();
    // Existing deviceSequence values were also consumed by preview-only reviews,
    // which are deliberately excluded from the new event log. Rotate the event
    // identity once so new event sequences begin at 1 with no false gaps.
    const eventLogVersion = meta.find((m) => m.key === 'reviewEventLogVersion')?.value;
    if (eventLogVersion !== 1) {
      this.deviceId = newUuid();
      this.deviceSequence = 0;
      this.queuePut('meta', 'device', { key: 'device', value: { deviceId: this.deviceId } });
      this.queuePut('meta', 'deviceSequence', { key: 'deviceSequence', value: 0 });
      this.queuePut('meta', 'reviewEventLogVersion', { key: 'reviewEventLogVersion', value: 1 });
    } else {
      const seq = meta.find((m) => m.key === 'deviceSequence')?.value;
      this.deviceSequence = typeof seq === 'number' ? seq : 0;
      for (const event of this.events.values()) {
        if (event.deviceId === this.deviceId) this.deviceSequence = Math.max(this.deviceSequence, event.deviceSequence);
      }
    }
    // The Lamport clock resumes past every stored event, so a restart (or a
    // sign-out and back in) can never re-issue a timestamp already in the log.
    const lam = meta.find((m) => m.key === 'lamport')?.value;
    this.lamport = typeof lam === 'number' ? lam : 0;
    for (const event of this.events.values()) {
      this.lamport = Math.max(this.lamport, event.lamport);
    }
    const mediaNames = (this.persistence as { mediaNames?: () => Promise<string[]> }).mediaNames;
    if (mediaNames) this.mediaNames = new Set(await mediaNames.call(this.persistence));
    this.reindex();
    this.ensureDefaults();
    // Finish deck deletes whose Undo window ended while the app was closed
    // (#125): the deck is already gone locally, so the delete events and
    // sync journal entries must still be recorded, or the delete would be
    // lost and a later sync could resurrect the deck.
    const pendingDeletes = meta.find((m) => m.key === 'pendingDeckDeletes')?.value as PendingDeckDelete[] | undefined;
    for (const p of pendingDeletes ?? []) {
      this.pendingDeckDeletes.set(p.deckId, p);
      this.finalizeDeckDelete(p.deckId);
    }
    this.checkDayRollover();
    this.emit();
  }

  private ensureDefaults() {
    this.journalAt = 1;
    try {
      this.ensureDefaultsInner();
    } finally {
      this.journalAt = undefined;
    }
  }

  private ensureDefaultsInner() {
    const now = this.clock();
    for (const nt of builtinNotetypes(now)) if (!this.notetypes.has(nt.id)) this.put('notetypes', nt);
    this.migratePreviousBuiltinIoTemplate();
    if (!this.configs.has(DEFAULT_CONFIG_ID)) {
      this.put('configs', { ...CLONE(DEFAULT_CONFIG), id: DEFAULT_CONFIG_ID, uid: DEFAULT_CONFIG_UID, name: 'Default', mod: now });
    }
    if (!this.decks.has(DEFAULT_DECK_ID)) {
      this.put('decks', { id: DEFAULT_DECK_ID, uid: DEFAULT_DECK_UID, name: 'Default', configId: DEFAULT_CONFIG_ID, mod: now });
    }
  }

  /**
   * A stored built-in Image Occlusion type that still carries the
   * previous built-in template untouched moves to the current
   * template; a customised template is user data and stays as it is.
   * The update is local-only: it neither journals nor bumps rev, so
   * it can never push over another device's customised server copy
   * before this device pulls it. Sync re-runs this after the pull
   * (FirestoreSyncClient), so a server copy that still holds the
   * previous template is adopted, migrated locally, and only then
   * released to push; a customised server copy is adopted and does
   * not match, so it survives. The card template's name is kept: a
   * renamed template with untouched text keeps its rename.
   */
  migratePreviousBuiltinIoTemplate() {
    for (const nt of this.notetypes.values()) {
      if (!hasPreviousBuiltinIoTemplate(nt, this.previousIoTemplateFingerprint)) continue;
      const migrated = { ...nt, ...currentBuiltinIoTemplate(nt.templates[0].name) };
      this.record('notetypes', nt.id);
      this.notetypes.set(nt.id, migrated);
      this.queuePut('notetypes', nt.id, migrated);
    }
  }

  private reindex() {
    this.revlogByCard.clear();
    for (const r of orderByDeviceStream([...this.revlog.values()])) {
      const list = this.revlogByCard.get(r.cardId);
      if (list) list.push(r);
      else this.revlogByCard.set(r.cardId, [r]);
    }
    this.cardsByNote.clear();
    for (const c of this.cards.values()) {
      const list = this.cardsByNote.get(c.noteId);
      if (list) list.push(c.id);
      else this.cardsByNote.set(c.noteId, [c.id]);
    }
    this.cardsByDeck = null;
    this.loadBalancerCache = null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** True while pulled remote records are being applied (not a local edit). */
  get isApplyingRemote(): boolean {
    return this.applyingRemote;
  }

  /** True while an atomic import or backup replace is in progress (#272); sync must not run. */
  get isImporting(): boolean {
    return this.importDepth > 0;
  }

  /**
   * How many imports/replaces have started on this collection (#272).
   * Sync compares it across a run so an import that started and
   * finished mid-run still stops the run at its next boundary.
   */
  get importGeneration(): number {
    return this.importGenerationCount;
  }

  emit() {
    this.version++;
    // During an import, listeners (the UI, the sync push scheduler) hear
    // about the change once, after commit or rollback — never mid-import,
    // when the collection holds a partial deck (#272).
    if (this.importDepth > 0) {
      this.emitDeferred = true;
      return;
    }
    for (const l of this.listeners) l();
  }

  newId(): number {
    const id = Math.max(this.clock(), this.lastId + 1);
    this.lastId = id;
    return id;
  }

  /**
   * Reseeds newId() from the max existing numeric id, so ids never go
   * backwards or collide with existing rows after a reload. Previously
   * lastId started at 0 on every load: a clock set backwards (or a reload
   * within the same millisecond as an old row) could reuse an id and the
   * revlog put would silently overwrite the earlier entry.
   */
  private reseedLastId() {
    let max = 0;
    for (const m of [this.cards, this.notes, this.notetypes, this.decks, this.configs, this.revlog]) {
      for (const id of m.keys()) if (id > max) max = id;
    }
    this.lastId = Math.max(this.lastId, max);
  }

  /**
   * One-time backfill for records stored before UUID identity existed: every
   * entity gains a uid (rev 1, v SCHEMA_VERSION); every revlog row gains an
   * eventId (`legacy-<id>`). Built-in notetypes (fixed ids 1-5) and the
   * Default deck/config (id 1) get stable deterministic uids so all devices
   * agree on their identity. Backfilled
   * records are queued for persistence. Idempotent: a second load finds the
   * fields present and writes nothing.
   */
  private migrateIdentity() {
    const stampEntity = (store: StoreName, rec: { id: number; uid?: string; rev?: number; v?: number }) => {
      let dirty = false;
      if (!rec.uid) {
        rec.uid =
          store === 'notetypes' && rec.id >= 1 && rec.id <= 5
            ? `builtin-notetype-${rec.id}`
            : store === 'decks' && rec.id === DEFAULT_DECK_ID
              ? DEFAULT_DECK_UID
              : store === 'configs' && rec.id === DEFAULT_CONFIG_ID
                ? DEFAULT_CONFIG_UID
                : newUuid();
        dirty = true;
      }
      if (rec.rev === undefined) {
        rec.rev = 1;
        dirty = true;
      }
      if (rec.v === undefined) {
        rec.v = SCHEMA_VERSION;
        dirty = true;
      }
      if (dirty) this.queuePut(store, rec.id, rec);
    };
    for (const c of this.cards.values()) stampEntity('cards', c);
    for (const n of this.notes.values()) stampEntity('notes', n);
    for (const n of this.notetypes.values()) stampEntity('notetypes', n);
    for (const d of this.decks.values()) stampEntity('decks', d);
    for (const c of this.configs.values()) stampEntity('configs', c);
    for (const r of this.revlog.values()) {
      let dirty = false;
      if (!r.eventId) {
        r.eventId = `legacy-${r.id}`;
        dirty = true;
      }
      if (r.v === undefined) {
        r.v = SCHEMA_VERSION;
        dirty = true;
      }
      if (dirty) this.queuePut('revlog', r.id, r);
    }
  }

  /**
   * Heals duplicate revlog rows (#150): two rows sharing an eventId are
   * the same review recorded twice. Materialisation keys by eventId, but
   * only against this instance's memory — a second writer sharing the
   * database (an app-update overlap, a second tab) can materialise a
   * pulled event before the first writer's row is visible to it, keyed
   * by a fresh numeric id. The duplicate then counts in every log-based
   * Stats section and feeds FSRS a phantom review, and no compensated
   * set can exclude it when its event was never undone. Collapse to one
   * row at load: keep the originator's row (the id the event carries)
   * when the event is in the log, else the earliest id. Extras are
   * deleted local-only; the event log is the transport, so nothing
   * syncs and other devices heal their own copies the same way.
   */
  private dedupeRevlog() {
    const byEventId = new Map<string, Revlog[]>();
    for (const row of this.revlog.values()) {
      if (!row.eventId) continue;
      const list = byEventId.get(row.eventId);
      if (list) list.push(row);
      else byEventId.set(row.eventId, [row]);
    }
    for (const [eventId, rows] of byEventId) {
      if (rows.length < 2) continue;
      const templateId = this.events.get(eventId)?.result.revlog?.id;
      rows.sort((a, b) => a.id - b.id);
      const keep = rows.find((r) => r.id === templateId) ?? rows[0];
      for (const row of rows) {
        if (row !== keep) this.remove('revlog', row.id, { journal: false });
      }
    }
  }

  // ---------- persistence + undo ----------

  private mapFor(store: StoreName): Map<IDBValidKey, unknown> {
    switch (store) {
      case 'cards':
        return this.cards as unknown as Map<IDBValidKey, unknown>;
      case 'notes':
        return this.notes as unknown as Map<IDBValidKey, unknown>;
      case 'notetypes':
        return this.notetypes as unknown as Map<IDBValidKey, unknown>;
      case 'decks':
        return this.decks as unknown as Map<IDBValidKey, unknown>;
      case 'configs':
        return this.configs as unknown as Map<IDBValidKey, unknown>;
      case 'revlog':
        return this.revlog as unknown as Map<IDBValidKey, unknown>;
      case 'events':
        return this.events as unknown as Map<IDBValidKey, unknown>;
      default:
        throw new Error(`no map for ${store}`);
    }
  }

  private record(store: StoreName, id: IDBValidKey) {
    if (!this.op) return;
    let m = this.op.before.get(store);
    if (!m) this.op.before.set(store, (m = new Map()));
    if (!m.has(id)) {
      const prev = this.mapFor(store).get(id);
      m.set(id, prev === undefined ? undefined : CLONE(prev));
    }
  }

  private put<T extends { id: number }>(store: StoreName, value: T, opts: { preserveRev?: boolean } = {}) {
    // First local edit of a note with no established merge base: capture
    // the pre-edit snapshot as the base (§11). The base is the common
    // ancestor of this edit and any concurrent remote edit; it must be
    // taken here, because by push time only the new state survives, and a
    // push-time snapshot would make the next merge discard the local edit.
    // Skipped for remote applies (applyingRemote), for undo restores (no
    // open transaction), and once a base exists (the base is the snapshot
    // before the first edit since it was established). The sync journal
    // is deliberately NOT consulted: a note created locally journals its
    // creation, and that entry must not block capturing the base for its
    // first edit.
    if (store === 'notes' && !this.applyingRemote && this.op) {
      const old = this.mapFor('notes').get(value.id) as Note | undefined;
      const next = value as unknown as Note;
      if (
        old &&
        !this.noteBases.has(next.uid) &&
        JSON.stringify({ fields: old.fields, tags: old.tags, notetypeId: old.notetypeId }) !==
          JSON.stringify({ fields: next.fields, tags: next.tags, notetypeId: next.notetypeId })
      ) {
        this.setNoteBase(next.uid, { fields: [...old.fields], tags: [...old.tags], rev: old.rev });
      }
    }
    // Record the prior row before stampIdentity can mutate a passed-in object.
    this.record(store, value.id);
    const map = this.mapFor(store) as Map<number, T>;
    const prev = map.get(value.id);
    // A today-only deck write is local bookkeeping (see
    // isTodayOnlyDeckWrite): keep the rev it carries and leave any
    // journal entry exactly as it was — a pristine entry stays pristine,
    // a pending genuine edit stays pending, and no entry is created.
    const todayOnly =
      store === 'decks' && prev !== undefined && isTodayOnlyDeckWrite(prev as unknown as Deck, value as unknown as Deck);
    this.stampIdentity(store, value, opts.preserveRev || todayOnly);
    map.set(value.id, value);
    if (store === 'cards') this.onCardChanged(prev as Card | undefined, value as unknown as Card);
    if (store === 'decks' || store === 'configs') this.loadBalancerCache = null;
    if (store === 'revlog') this.onRevlogChanged(prev as Revlog | undefined, value as unknown as Revlog);
    this.queuePut(store, value.id, value);
    if (!todayOnly) this.journal(store, value.id);
  }

  /**
   * Guarantees every stored record carries its sync identity, however it was
   * created (app code, .apkg import, backup restore, remote apply): a uid on
   * entities, an eventId on revlog rows, rev 1 / SCHEMA_VERSION when absent.
   * rev advances by 1 when the caller spreads the stored record without
   * bumping it (a fresh local mutation); a caller restoring an older snapshot
   * (undo) or applying a remote record keeps the rev it carries.
   */
  private migrateReviewEvent(event: ReviewEvent): ReviewEvent {
    let current = event;
    if (current.v === 1) {
      if (current.kind === 'review' && current.sched) {
        const { revlogs = [], ...sched } = current.sched;
        const baseMemoryState =
          sched.scheduler === 'fsrs' && current.baseState.state !== CardState.New
            ? currentMemory(
                current.baseState,
                normalizeWeights(sched.conf.fsrsParams),
                sched.conf.historicalRetention ?? 0.9,
                revlogs,
                sched,
              )
            : null;
        current = { ...current, v: 2, sched: { ...sched, baseMemoryState } };
      } else {
        current = { ...current, v: 2 };
      }
    }
    if (current.v === 2) {
      // v3 adds the Lamport timestamp. Events written before it never left
      // this device (no transport exists yet), so the per-device sequence —
      // which already preserves each device's causal order — is a sound
      // Lamport value for them. Fall through: the pin-fill below must also
      // run for v1/v2 events, which were written before pinning.
      const lamport = (current as unknown as { lamport?: number }).lamport ?? current.deviceSequence;
      current = { ...current, v: 3, lamport };
    }
    if (current.v !== 3) throw new Error(`Unsupported review event schema version: ${event.v}`);
    // Fill pinned scheduler inputs on review events written before pinning
    // (§6.4). They are reconstructed exactly: the version from the
    // scheduler kind, elapsed days from the stored base state and day, and
    // the fuzz-seed reps from the stored base state's reps.
    if (current.kind === 'review' && current.sched) {
      const sched = current.sched;
      if (
        sched.schedVersion === undefined ||
        sched.elapsedDays === undefined ||
        sched.dueElapsedDays === undefined ||
        sched.seedReps === undefined
      ) {
        current = {
          ...current,
          sched: {
            ...sched,
            // Unpinned events predate version pinning, so they were
            // computed by the legacy implementation, not the current one.
            schedVersion: sched.schedVersion ?? LEGACY_SCHED_VERSIONS[sched.scheduler],
            elapsedDays:
              sched.elapsedDays ??
              elapsedDays(current.baseState, { today: sched.today, rolloverHour: sched.rolloverHour }),
            // Due-based elapsed (#174) reconstructs exactly from the
            // stored base state's interval and due day.
            dueElapsedDays: sched.dueElapsedDays ?? dueElapsedDays(current.baseState, sched.today),
            seedReps: sched.seedReps ?? current.baseState.reps,
          },
        };
      }
    }
    return current;
  }

  private putEvent(rawEvent: ReviewEvent) {
    const event = this.migrateReviewEvent(rawEvent);
    this.record('events', event.eventId);
    this.events.set(event.eventId, event);
    this.queuePut('events', event.eventId, event);
    if (event.deviceId === this.deviceId && event.deviceSequence > this.deviceSequence) {
      this.deviceSequence = event.deviceSequence;
      this.queuePut('meta', 'deviceSequence', { key: 'deviceSequence', value: this.deviceSequence });
    }
    this.observeLamport(event.lamport);
  }

  /**
   * Lamport tick: every local event carries a timestamp strictly greater
   * than every event this device has seen. Persisted in meta in the same
   * flush batch as the event.
   */
  private tickLamport(): number {
    this.lamport += 1;
    this.queuePut('meta', 'lamport', { key: 'lamport', value: this.lamport });
    return this.lamport;
  }

  /** Lamport observe: a pulled event advances the clock past its timestamp. */
  private observeLamport(remoteLamport: number): void {
    if (remoteLamport > this.lamport) {
      this.lamport = remoteLamport;
      this.queuePut('meta', 'lamport', { key: 'lamport', value: this.lamport });
    }
  }

  private stampIdentity(store: StoreName, value: { id: number }, preserveRev = false) {
    const v = value as unknown as Record<string, unknown>;
    if (store === 'revlog') {
      if (typeof v.eventId !== 'string' || !v.eventId) v.eventId = `legacy-${value.id}`;
      if (v.v === undefined) v.v = SCHEMA_VERSION;
      return;
    }
    if (typeof v.uid !== 'string' || !v.uid) v.uid = newUuid();
    if (v.v === undefined) v.v = SCHEMA_VERSION;
    if (v.rev === undefined) {
      v.rev = 1;
    } else if (!preserveRev) {
      const prev = this.mapFor(store).get(value.id) as { rev?: number } | undefined;
      if (prev !== undefined && prev.rev !== undefined && prev.rev === v.rev) v.rev = prev.rev + 1;
    }
  }

  private journal(store: string, id: number | string) {
    if (this.applyingRemote) return;
    const key = `${store}:${id}`;
    if (this.journalAt !== undefined) {
      // Low-priority write (defaults, shared content): any server copy wins.
      if (!this.syncJournal.has(key)) this.syncJournal.set(key, this.journalAt);
    } else {
      this.syncJournal.set(key, Math.max(this.clock(), (this.syncJournal.get(key) ?? 0) + 1));
    }
    this.journalDirty = true;
  }
  private journalDirty = false;

  /**
   * Removes a row from a live map and queues the storage delete. With
   * `journal: false` the removal is local-only: no sync journal entry and
   * no deleted-uid tombstone. Deck delete-undo (#125) uses that for the
   * first phase of a delete — the deck leaves the live maps immediately,
   * but nothing syncs until the Undo window expires and the delete is
   * finalized, so an Undo has nothing to un-sync.
   */
  private remove(store: StoreName, id: IDBValidKey, opts: { journal?: boolean } = {}) {
    this.record(store, id);
    const map = this.mapFor(store);
    const prev = map.get(id);
    if (prev === undefined) return;
    if (opts.journal !== false && !this.applyingRemote) {
      const uid = (prev as { uid?: string }).uid;
      if (typeof uid === 'string' && uid) {
        this.deletedUids.set(`${store}:${id}`, uid);
        this.queuePut('meta', 'deletedUids', { key: 'deletedUids', value: [...this.deletedUids] });
      }
    }
    map.delete(id);
    if (store === 'cards') this.onCardChanged(prev as Card, undefined);
    if (store === 'decks' || store === 'configs') this.loadBalancerCache = null;
    if (store === 'revlog') this.onRevlogChanged(prev as Revlog, undefined);
    this.puts.get(store)?.delete(id);
    if (!this.dels.has(store)) this.dels.set(store, new Set());
    this.dels.get(store)!.add(id);
    this.scheduleFlush();
    if (opts.journal !== false && store !== 'events') this.journal(store, id as number);
  }

  /**
   * Records the sync side of a removal whose row is already gone from the
   * live maps: the deleted-uid tombstone and the journal entry. The second
   * phase of a deck delete (#125) calls this for each snapshotted record
   * once the Undo window expires.
   */
  private journalRemoval(store: StoreName, id: number, uid: string) {
    if (!this.applyingRemote) {
      this.deletedUids.set(`${store}:${id}`, uid);
      this.queuePut('meta', 'deletedUids', { key: 'deletedUids', value: [...this.deletedUids] });
    }
    this.journal(store, id);
  }

  private queuePut(store: StoreName, key: IDBValidKey, value: unknown) {
    if (!this.puts.has(store)) this.puts.set(store, new Map());
    this.puts.get(store)!.set(key, value);
    this.dels.get(store)?.delete(key);
    this.scheduleFlush();
  }

  private onCardChanged(prev: Card | undefined, next: Card | undefined) {
    this.cardsByDeck = null;
    this.loadBalancerCache = null;
    if (prev && (!next || prev.noteId !== next.noteId)) {
      const list = this.cardsByNote.get(prev.noteId);
      if (list) {
        const i = list.indexOf(prev.id);
        if (i >= 0) list.splice(i, 1);
      }
    }
    if (next && (!prev || prev.noteId !== next.noteId)) {
      const list = this.cardsByNote.get(next.noteId);
      if (list) list.push(next.id);
      else this.cardsByNote.set(next.noteId, [next.id]);
    }
  }

  private onRevlogChanged(prev: Revlog | undefined, next: Revlog | undefined) {
    if (prev) {
      const list = this.revlogByCard.get(prev.cardId);
      if (list) {
        const i = list.findIndex((r) => r.id === prev.id);
        if (i >= 0) list.splice(i, 1);
      }
    }
    if (next) {
      const list = this.revlogByCard.get(next.cardId);
      if (!list) this.revlogByCard.set(next.cardId, [next]);
      else {
        list.push(next);
        list.splice(0, list.length, ...orderByDeviceStream(list));
      }
    }
  }

  private scheduleFlush() {
    // Held during an import (#272): the import's commit flush writes
    // everything in one transaction, so a timer flush mid-import can
    // never persist a partial deck.
    if (this.importDepth > 0) return;
    if (this.flushTimer) return;
    // A failure here is already recorded (lastFlushError) and reported to
    // onFlushError listeners; swallow the rejection so the timer path never
    // produces an unhandled rejection.
    this.flushTimer = setTimeout(() => void this.flush().catch(() => {}), 150);
  }

  /** Subscribes to flush failures (quota, I/O errors). Returns an unsubscribe function. */
  onFlushError(fn: (err: Error) => void): () => void {
    this.flushErrorListeners.add(fn);
    return () => this.flushErrorListeners.delete(fn);
  }

  private notifyFlushError(err: Error) {
    for (const l of this.flushErrorListeners) l(err);
  }

  /**
   * Writes pending changes to storage.
   *
   * A rejected write never poisons the chain: the next flush still runs,
   * and the failed batch is re-queued (without overwriting newer values
   * queued since) so no write is silently dropped. The rejection still
   * propagates to this call's awaiter so the UI can explain it.
   */
  async flush(): Promise<void> {
    if (this.importDepth > 0 && !this.importCommitting) {
      // Held during an import (#272), including the page-hide flush and
      // the importers' own end-of-import flush: only importAtomically's
      // commit flush writes, once, so a failure cannot leave a partial
      // import persisted. Queued writes (the import's and any unsaved
      // work from before it) are written by that commit, or restored to
      // the queue by the rollback.
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
      return;
    }
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.journalDirty) {
      this.journalDirty = false;
      this.queuePut('meta', 'syncJournal', { key: 'syncJournal', value: [...this.syncJournal] });
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const puts = this.puts;
    const dels = this.dels;
    this.puts = new Map();
    this.dels = new Map();
    const run = async () => {
      try {
        await this.persistence.write(puts, dels);
        this.lastFlushError = null;
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        this.requeue(puts, dels);
        this.lastFlushError = err;
        // During an import the caller reports the failure itself, with
        // the rollback outcome; the generic "changes are kept and will
        // be retried" toast would be wrong for a rolled-back import and
        // would double-report (#272).
        if (this.importDepth === 0) this.notifyFlushError(err);
        throw err;
      }
    };
    // Recover the chain on rejection: .then(run, run) runs the write even
    // when the previous flush failed, so one bad write cannot block later ones.
    this.flushing = this.flushing.then(run, run);
    return this.flushing;
  }

  /**
   * Merges a failed batch back into the pending queue for retry on the next
   * flush. Newer values queued since the batch was taken win; a newer
   * delete wins over an older put and vice versa.
   */
  private requeue(puts: Map<StoreName, Map<IDBValidKey, unknown>>, dels: Map<StoreName, Set<IDBValidKey>>) {
    for (const [store, map] of puts) {
      let target = this.puts.get(store);
      if (!target) this.puts.set(store, (target = new Map()));
      const storeDels = this.dels.get(store);
      for (const [k, v] of map) {
        if (target.has(k) || storeDels?.has(k)) continue;
        target.set(k, v);
      }
    }
    for (const [store, keys] of dels) {
      let target = this.dels.get(store);
      if (!target) this.dels.set(store, (target = new Set()));
      const storePuts = this.puts.get(store);
      for (const k of keys) {
        if (storePuts?.has(k)) continue;
        target.add(k);
      }
    }
  }

  /** Runs `fn` as one undoable operation. */
  transact<T>(
    label: string,
    fn: () => T,
    opts: { undoable?: boolean; cardId?: number; intentKey?: string } = {},
  ): T {
    const outer = this.op;
    if (outer) return fn();
    const op: UndoEntry = { label, before: new Map(), cardId: opts.cardId, intentKey: opts.intentKey };
    // A transaction may touch many records before an unexpected exception.
    // Preserve the pending write set too, so rollback neither drops older
    // unsaved work nor leaves failed transaction writes queued for persistence.
    const putsBefore = new Map<StoreName, Map<IDBValidKey, unknown>>();
    for (const [store, values] of this.puts) {
      putsBefore.set(store, new Map([...values].map(([key, value]) => [key, CLONE(value)])));
    }
    const delsBefore = new Map<StoreName, Set<IDBValidKey>>();
    for (const [store, keys] of this.dels) delsBefore.set(store, new Set(keys));
    const syncJournalBefore = new Map(this.syncJournal);
    const answeredIntentsBefore = new Map(this.answeredIntents);
    const journalDirtyBefore = this.journalDirty;
    const lastIdBefore = this.lastId;
    const deviceSequenceBefore = this.deviceSequence;
    const lamportBefore = this.lamport;
    this.op = op;
    try {
      const result = fn();
      if (op.before.size && !['Answer', 'Mark', 'Unmark', 'Flag', 'Collapse'].includes(label)) {
        this.queueGeneration++;
      }
      if (opts.undoable !== false && !op.nonUndoable && op.before.size) {
        this.undoStack.push(op);
        if (this.undoStack.length > 30) this.undoStack.shift();
      }
      return result;
    } catch (error) {
      for (const [store, records] of op.before) {
        const map = this.mapFor(store);
        for (const [id, previous] of records) {
          if (previous === undefined) map.delete(id);
          else map.set(id, previous);
        }
      }
      this.puts = putsBefore;
      this.dels = delsBefore;
      this.syncJournal = syncJournalBefore;
      this.answeredIntents = answeredIntentsBefore;
      this.journalDirty = journalDirtyBefore;
      this.lastId = lastIdBefore;
      this.deviceSequence = deviceSequenceBefore;
      this.lamport = lamportBefore;
      this.reindex();
      throw error;
    } finally {
      this.op = null;
      this.emit();
    }
  }

  get undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  undo(): UndoEntry | undefined {
    const entry = this.undoStack.pop();
    if (!entry) return undefined;
    this.queueGeneration++;
    if (entry.intentKey) this.answeredIntents.delete(entry.intentKey);

    const createdEvents = [...(entry.before.get('events') ?? [])]
      .filter(([, previous]) => previous === undefined)
      .map(([id]) => this.events.get(String(id)))
      .filter((event): event is ReviewEvent => !!event);
    const createdEventIds = new Set(createdEvents.map((event) => event.eventId));

    // A card with a delete event in the log stays deleted: undoing an
    // earlier op must not resurrect it (the next replay would delete it
    // again). Its orphaned note stays deleted too.
    const deletedCardUids = new Set<string>();
    const deletedNoteIds = new Set<number>();
    for (const [, previous] of entry.before.get('cards') ?? []) {
      if (previous === undefined) continue;
      const card = previous as Card;
      const hasDelete = [...this.events.values()].some(
        (event) => event.cardUid === card.uid && event.manual?.action === 'delete',
      );
      if (hasDelete) {
        deletedCardUids.add(card.uid);
        deletedNoteIds.add(card.noteId);
      }
    }

    // Same rule for a deck delete inside its Undo window (#125): the
    // deck, its cards and their notes are already out of the live maps,
    // so undoing an earlier op (e.g. a review graded just before the
    // delete) must not resurrect any of them before the window expires.
    // The pending delete's own Undo toast is the only way those records
    // come back.
    const pendingCardUids = new Set<string>();
    const pendingNoteIds = new Set<number>();
    const pendingDeckIds = new Set<number>();
    for (const pending of this.pendingDeckDeletes.values()) {
      for (const card of pending.cards) pendingCardUids.add(card.uid);
      for (const note of pending.notes) pendingNoteIds.add(note.id);
      for (const deck of pending.decks) pendingDeckIds.add(deck.id);
    }

    for (const [store, records] of entry.before) {
      for (const [id, previous] of records) {
        const currentRevlog = store === 'revlog' ? this.revlog.get(id as number) : undefined;
        // Review history is append-only. Undo is represented by a compensating
        // manual event; it never removes the original event or its revlog row.
        if (store === 'events' && previous === undefined && createdEventIds.has(String(id))) continue;
        if (
          store === 'revlog' &&
          previous === undefined &&
          currentRevlog &&
          createdEventIds.has(currentRevlog.eventId)
        ) continue;
        // Never roll back the per-device event sequence after an event has been
        // written. The compensation receives the next sequence number.
        if (store === 'meta' && id === 'deviceSequence' && createdEvents.length) continue;
        if (store === 'cards' && previous !== undefined && deletedCardUids.has((previous as Card).uid)) continue;
        if (store === 'notes' && previous !== undefined && deletedNoteIds.has(id as number)) continue;
        if (store === 'cards' && previous !== undefined && pendingCardUids.has((previous as Card).uid)) continue;
        if (store === 'notes' && previous !== undefined && pendingNoteIds.has(id as number)) continue;
        if (store === 'decks' && previous !== undefined && pendingDeckIds.has(id as number)) continue;
        if (previous === undefined) this.remove(store, id);
        else if (store === 'events') this.putEvent(CLONE(previous) as ReviewEvent);
        else this.put(store, CLONE(previous) as { id: number });
      }
    }

    const patchFields = [
      'state', 'due', 'ivl', 'ease', 'reps', 'lapses', 'step', 'stability',
      'difficulty', 'lastReview', 'suspended', 'buried', 'buriedDay', 'flag',
    ] as const;
    const latestByCard = new Map<string, ReviewEvent>();
    for (const event of createdEvents) {
      const prior = latestByCard.get(event.cardUid);
      if (!prior || event.deviceSequence > prior.deviceSequence) latestByCard.set(event.cardUid, event);
    }
    for (const event of latestByCard.values()) {
      const restored = this.cards.get(event.baseState.id);
      if (!restored) continue;
      const now = this.clock();
      const compensated: Card = {
        ...restored,
        rev: event.result.card.rev + 1,
        mod: now,
      };
      this.put('cards', compensated);
      const patch: Extract<NonNullable<ReviewEvent['manual']>, { action: 'patch' }>['patch'] = {};
      for (const field of patchFields) {
        if (event.result.card[field] !== compensated[field]) {
          (patch as Record<string, unknown>)[field] = compensated[field] === undefined ? null : compensated[field];
        }
      }
      this.recordManualEvent(event.result.card, this.cards.get(compensated.id)!, { action: 'patch', patch, undoOfEventId: event.eventId }, now);
      const compensatedCard = this.cards.get(compensated.id);
      if (compensatedCard) this.reconcileLeechTagForCard(compensatedCard);
    }

    this.emit();
    return entry;
  }

  saveSettings(patch: Partial<Settings>) {
    // Queue-affecting settings rebuild a study session's cached queue;
    // cosmetic ones (theme, tutorial flag) do not.
    if (
      patch.scheduler !== undefined ||
      patch.learnAheadMins !== undefined ||
      patch.newIgnoresReviewLimit !== undefined ||
      patch.rolloverHour !== undefined
    ) {
      this.queueGeneration++;
    }
    this.settings = { ...this.settings, ...patch };
    this.queuePut('meta', 'settings', { key: 'settings', value: this.settings });
    this.journal('settings', 'settings');
    this.emit();
  }

  /** Records for the pending journal entries, oldest first. */
  pendingChanges(limit: number): { key: string; store: string; id: string; changedAt: number; data: unknown | null }[] {
    const out = [];
    const entries = [...this.syncJournal].sort((a, b) => a[1] - b[1]).slice(0, limit);
    for (const [key, changedAt] of entries) {
      const i = key.indexOf(':');
      const store = key.slice(0, i);
      const id = key.slice(i + 1);
      let data: unknown | null;
      if (store === 'settings') data = this.settings;
      else data = this.mapFor(store as StoreName).get(Number(id)) ?? null;
      out.push({ key, store, id, changedAt, data });
    }
    return out;
  }

  /** Drops journal entries that were pushed, unless they changed again since. */
  markPushed(sent: { key: string; changedAt: number }[]) {
    for (const s of sent) if (this.syncJournal.get(s.key) === s.changedAt) this.syncJournal.delete(s.key);
    this.journalDirty = true;
    this.scheduleFlush();
  }

  // ---------- Firestore sync (issue #34) ----------

  saveFirestoreSyncState(state: FirestoreSyncState) {
    this.firestoreSyncState = state;
    this.queuePut('meta', 'firestoreSyncState', { key: 'firestoreSyncState', value: state });
  }

  getSyncConflicts(): SyncConflict[] {
    return [...this.syncConflicts];
  }

  /** The per-field merge base for a note, or null when never established. */
  getNoteBase(uid: string): NoteMergeBase | null {
    return this.noteBases.get(uid) ?? null;
  }

  setNoteBase(uid: string, base: NoteMergeBase) {
    this.noteBases.set(uid, base);
    this.queuePut('meta', 'noteBases', { key: 'noteBases', value: [...this.noteBases.entries()] });
  }

  recordSyncConflict(conflict: SyncConflict) {
    // One open conflict per (store, uid, field): a re-pull re-merges the
    // same remote doc and would otherwise record the same conflict again
    // under a fresh id on every sync. A later edit refreshes the recorded
    // values by replacing the open entry.
    this.syncConflicts = [
      ...this.syncConflicts.filter(
        (c) => c.id === conflict.id || !(c.status === 'open' && c.store === conflict.store && c.uid === conflict.uid && c.field === conflict.field),
      ),
      conflict,
    ];
    this.queuePut('meta', 'syncConflicts', { key: 'syncConflicts', value: this.syncConflicts });
    this.scheduleFlush();
  }

  /**
   * Reads the uid stashed when a row was deleted, without consuming it.
   * The tombstone push peeks during batch assembly and consumes the stash
   * (dropDeletedUid) only after the tombstone write lands: a failed write
   * must leave the stash intact for the retry, or the deletion is
   * silently lost (§7).
   */
  peekDeletedUid(store: string, id: string | number): string | undefined {
    return this.deletedUids.get(`${store}:${id}`);
  }

  dropDeletedUid(store: string, id: string | number) {
    const key = `${store}:${id}`;
    if (this.deletedUids.delete(key)) {
      this.queuePut('meta', 'deletedUids', { key: 'deletedUids', value: [...this.deletedUids] });
    }
  }

  /** Drops a journal entry without applying anything (tombstone / snapshot guard). */
  dropJournalEntry(store: string, id: string | number) {
    if (this.syncJournal.delete(`${store}:${id}`)) this.journalDirty = true;
  }

  /** True when anything is waiting to be pushed: journal entries or pending events. */
  hasPendingSync(): boolean {
    return this.pendingSyncCount() > 0;
  }

  /** Journal entries plus pending review events (the Firestore outbox). */
  pendingSyncCount(): number {
    let pending = this.syncJournal.size;
    for (const event of this.events.values()) if (event.delivery === 'pending') pending++;
    return pending;
  }

  /** Pending review events, oldest first by per-device sequence (§10). */
  pendingEvents(limit: number): ReviewEvent[] {
    return [...this.events.values()]
      .filter((event) => event.delivery === 'pending')
      .sort(
        (a, b) =>
          a.deviceSequence - b.deviceSequence ||
          a.lamport - b.lamport ||
          a.eventId.localeCompare(b.eventId),
      )
      .slice(0, limit);
  }

  /**
   * Marks events acked by the server (§4). Only acked events leave the
   * outbox; the caller passes exactly the acked ids, never the sent list.
   * A revlog row carried by an acked event is no longer pushed separately:
   * its journal entry is dropped here, since the event is the revlog
   * transport and the row will arrive on other devices through replay.
   */
  markEventsAcked(eventIds: string[]) {
    for (const eventId of eventIds) {
      const event = this.events.get(eventId);
      if (!event || event.delivery === 'acked') continue;
      this.putEvent({ ...event, delivery: 'acked' });
      const revlogId = event.result.revlog?.id;
      if (revlogId !== undefined) {
        if (this.syncJournal.delete(`revlog:${revlogId}`)) this.journalDirty = true;
      }
      this.dropJournalEntry('events', eventId);
    }
    this.scheduleFlush();
  }

  /** Lets the sync engine bracket a pull page as a remote apply (no journaling). */
  beginRemoteApply() {
    this.applyingRemote = true;
  }

  endRemoteApply() {
    this.applyingRemote = false;
    this.queueGeneration++;
  }

  /**
   * Applies one pulled Firestore record doc (design §11-lite for v1).
   * Ordering is by (rev, updatedBy), never by wall clock: a doc is applied
   * when no local row exists, when its rev is newer, or on an equal rev
   * when its writer sorts after the local row's last writer. A local row with an unpushed
   * genuine journal entry is never overwritten — the local edit wins until pushed.
   * A low-priority entry (changedAt 1: a pristine Default deck/config or
   * built-in notetype this device minted, never edited) is not a local
   * edit: the server copy wins outright, which is how a fresh device
   * adopts the account's Default records on its first sync (#244). The
   * same adoption applies when the server Default carries a legacy
   * random uid and lands on the local id-1 row under a different uid —
   * unless that local row was genuinely edited (rev past 1), in which
   * case the local edit already pushed and is not overwritten either.
   * A deck doc for a deck inside its delete-Undo window is never applied:
   * the row is gone from the live maps but the delete is not final yet,
   * so the remote doc would resurrect it (#64).
   * Cards are special: the event log is authoritative for live cards, so a
   * card doc only materialises a missing row (fresh device) and is skipped
   * when the row exists or a delete event is in the log. Deck docs never
   * carry `today`: counters are derived from the event log locally (§13.1).
   * Returns true when the doc changed local state.
   */
  applyFirestoreRecord(store: string, data: Record<string, unknown>): boolean {
    if (!['cards', 'notes', 'notetypes', 'decks', 'configs'].includes(store)) return false;
    const uid = data.uid as string | undefined;
    if (typeof uid !== 'string' || !uid) return false;
    // A deck inside its delete-Undo window (#64): the row is gone from the
    // live maps but the delete is not real until finalize, and the remote
    // doc still exists (it was pushed before the delete). Applying it here
    // would resurrect the deck mid-window, and finalize would never
    // notice. After finalize the tombstone cleans up a late pull instead,
    // so the guard only needs the pending snapshots.
    if (store === 'decks') {
      for (const pending of this.pendingDeckDeletes.values()) {
        if (pending.decks.some((d) => d.uid === uid)) return false;
      }
    }
    if (store === 'cards') {
      const local = [...this.cards.values()].find((c) => c.uid === uid);
      if (local) return false;
      if ([...this.events.values()].some((e) => e.cardUid === uid && e.manual?.action === 'delete')) return false;
      const card = data as unknown as Card;
      if (typeof card.id !== 'number') return false;
      this.put('cards', structuredClone(card));
      return true;
    }
    const map = this.mapFor(store as StoreName);
    const local = [...map.values()].find((r) => (r as { uid?: string }).uid === uid) as
      | { id: number; rev: number; uid: string }
      | undefined;
    const row = structuredClone(data) as unknown as { id: number };
    if (typeof row.id !== 'number') return false;
    // The row this doc would land on by numeric id. For the Default
    // deck/config that is the adoption case: a legacy random-uid server
    // record overwrites the pristine local id-1 row.
    const localById = map.get(row.id) as { id: number; rev: number; uid: string } | undefined;
    const pending = local ? this.syncJournal.get(`${store}:${local.id}`) : undefined;
    if (pending !== undefined && pending !== 1) return false;
    if (localById && localById.uid !== uid) {
      const pendingById = this.syncJournal.get(`${store}:${localById.id}`);
      // A genuinely edited local row (unpushed, or already pushed at a
      // rev past the pristine 1) is never overwritten by a different-uid
      // doc landing on its id; local edits win (#244).
      if ((pendingById !== undefined && pendingById !== 1) || localById.rev > 1) return false;
    }
    const incomingRev = typeof data.rev === 'number' ? data.rev : 0;
    // A pristine local row (low-priority journal entry) adopts the
    // server copy regardless of rev: it was never edited, so there is
    // nothing local to order against.
    if (local && pending !== 1) {
      const incomingBy = typeof data.updatedBy === 'string' ? data.updatedBy : '';
      if (incomingRev < local.rev) return false;
      // Equal rev: the writer ids decide, against the local row's last
      // writer — not this device. Two devices holding different content
      // at the same rev must make the same apply/reject decision, or they
      // stay diverged permanently.
      const localBy = (local as { updatedBy?: string }).updatedBy ?? this.deviceId;
      if (incomingRev === local.rev && incomingBy <= localBy) return false;
    }
    if (store === 'decks') {
      // Counters (and custom-study extras) are local state the wire
      // never carries; adoption must not lose what was studied on this
      // device before the first sync.
      const prior = (local ?? localById) as unknown as Deck | undefined;
      if (prior) (row as unknown as Deck).today = prior.today;
    }
    // The incoming rev is authoritative; an equal-rev tiebreak winner
    // must not come back at rev+1 or the two sides never converge.
    this.put(store as StoreName, row, { preserveRev: true });
    return true;
  }

  /**
   * Applies one pulled note doc with the per-field merge (§11). When the
   * note has no unpushed local edit and the remote revision is strictly
   * newer, the remote note applies wholesale (the merge against a base
   * equal to local would produce the same result). Otherwise the fields
   * merge against the base; same-field conflicts are recorded with both
   * values and the local value is kept. A merged note that takes remote
   * values is journaled only when the server does not already hold it
   * (see below). Returns whether local state changed and whether the apply
   * was wholesale: only a wholesale apply advances the merge base (the
   * last version both sides have seen); a merge keeps the old base until
   * its push is acked (see FirestoreSyncState.noteBasesPendingAdvance).
   */
  applyNoteDoc(
    remote: Note,
    base: NoteMergeBase | null,
  ): { applied: boolean; note: Note; conflicts: SyncConflict[]; wholesale: boolean } {
    const local = [...this.notes.values()].find((n) => n.uid === remote.uid);
    if (!local) {
      this.put('notes', structuredClone(remote));
      return { applied: true, note: remote, conflicts: [], wholesale: true };
    }
    const hadPending = this.syncJournal.has(`notes:${local.id}`);
    if (!hadPending && remote.rev > local.rev) {
      this.put('notes', structuredClone(remote));
      return { applied: true, note: remote, conflicts: [], wholesale: true };
    }
    if (!hadPending && remote.rev < local.rev) return { applied: false, note: local, conflicts: [], wholesale: false };
    const remoteDevice = (remote as unknown as { updatedBy?: string }).updatedBy ?? '';
    const merged = mergeNoteFields(local, remote, base, {
      localDevice: this.deviceId,
      remoteDevice,
      now: this.clock(),
    });
    for (const conflict of merged.conflicts) {
      this.recordSyncConflict(conflict);
    }
    const changed =
      JSON.stringify({ fields: merged.note.fields, tags: merged.note.tags }) !==
      JSON.stringify({ fields: local.fields, tags: local.tags });
    if (!changed) return { applied: false, note: local, conflicts: merged.conflicts, wholesale: false };
    // The merged note is journaled (pushed) exactly when the server does
    // not already hold it: a merge that only takes remote values equals the
    // remote doc, so there is nothing to push; a merge that keeps any local
    // value is new state the other device has never seen. Without this, a
    // disjoint merge (A edits field 0, B edits field 1, B's push overwrites
    // the server doc) would converge locally on A and never reach B.
    const differsFromRemote =
      JSON.stringify({ fields: merged.note.fields, tags: merged.note.tags }) !==
      JSON.stringify({ fields: remote.fields, tags: remote.tags });
    if (differsFromRemote) {
      const wasApplying = this.applyingRemote;
      this.applyingRemote = false;
      try {
        this.put('notes', merged.note);
      } finally {
        this.applyingRemote = wasApplying;
      }
    } else {
      this.put('notes', merged.note);
    }
    return { applied: true, note: merged.note, conflicts: merged.conflicts, wholesale: false };
  }

  /**
   * Applies a pulled tombstone (§7): the entity leaves the live set
   * locally and its journal entry is dropped, so a stale local copy is
   * never re-pushed. The delete event in the log remains the history;
   * when it arrives later, replay materialises the revlog rows.
   *
   * A note-type tombstone also cascades to any notes of the type still
   * held locally (#45): a note created on this device while another
   * device deleted the type was never seen by the deleting device, so
   * no note/card tombstones for it exist yet. Those orphans are deleted
   * with journaled cleanup (delete events plus tombstoned removals), so
   * the next push removes their server docs and every device converges
   * instead of keeping notes whose type no longer exists.
   */
  applyTombstone(tombstone: { store: string; uid: string; deletedAt: number }): boolean {
    const store = tombstone.store as StoreName;
    if (!['cards', 'notes', 'notetypes', 'decks', 'configs'].includes(store)) return false;
    const map = this.mapFor(store);
    const local = [...map.values()].find((r) => (r as { uid?: string }).uid === tombstone.uid) as
      | { id: number }
      | undefined;
    if (!local) return false;
    this.remove(store, local.id);
    this.dropJournalEntry(store, local.id);
    this.dropDeletedUid(store, local.id);
    if (store === 'notes') {
      for (const cardId of this.cardsByNote.get(local.id) ?? []) {
        const card = this.cards.get(cardId);
        if (card) {
          this.remove('cards', card.id);
          this.dropJournalEntry('cards', card.id);
          this.dropDeletedUid('cards', card.id);
        }
      }
    }
    if (store === 'notetypes') this.cascadeDeleteNotetypeNotes(local.id);
    return true;
  }

  /**
   * Full snapshot guard (§7): after a >90-day offline stretch, any local
   * entity absent from the live snapshot and absent from the tombstone set
   * is treated as deleted. Removed locally, never re-pushed. The one
   * exception is the note-type cascade (#45): notes of a guard-removed
   * type that are still in the live snapshot (created concurrently with
   * the type's deletion) are deleted with journaled cleanup, exactly as
   * for a pulled note-type tombstone, or they would stay orphaned.
   */
  applySnapshotGuard(live: Map<string, Set<string>>, tombstoned: Set<string>): number {
    let removed = 0;
    const removedNotetypeIds: number[] = [];
    for (const store of ['cards', 'notes', 'notetypes', 'decks', 'configs'] as const) {
      const liveUids = live.get(store);
      if (!liveUids) continue;
      const map = this.mapFor(store);
      for (const row of [...map.values()]) {
        const uid = (row as { uid?: string }).uid;
        if (typeof uid !== 'string' || liveUids.has(uid) || tombstoned.has(uid)) continue;
        const id = (row as { id: number }).id;
        this.remove(store, id);
        this.dropJournalEntry(store, id);
        this.dropDeletedUid(store, id);
        if (store === 'notetypes') removedNotetypeIds.push(id);
        removed++;
      }
    }
    for (const id of removedNotetypeIds) {
      const counts = this.cascadeDeleteNotetypeNotes(id);
      removed += counts.notes + counts.cards;
    }
    return removed;
  }

  /**
   * Today's counter totals from the local event log (§13.1), for the
   * `counters/{day}` doc: absolute values, counted once per review by home
   * deck, with the last counted event in canonical order as the
   * counted-through marker. The day label is rollover-aware.
   */
  deriveTodayCounters(): {
    day: string;
    newDone: number;
    revDone: number;
    countedThrough: { lamport: number; deviceId: string; eventId: string } | null;
  } {
    const { totals, countedThrough } = this.countTodayReviewEvents();
    const start = dayStart(this.today, this.settings.rolloverHour);
    const d = new Date(start);
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
      day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      newDone: totals.newDone,
      revDone: totals.revDone,
      countedThrough,
    };
  }

  /** Applies records from the sync server. Local changes that are newer win. */
  applyRemote(rows: { store: string; id: string; changedAt: number; data: unknown | null }[]): number {
    let applied = 0;
    let changedEntities = false;
    this.applyingRemote = true;
    try {
      for (const r of rows) {
        const local = this.syncJournal.get(`${r.store}:${r.id}`);
        if (local !== undefined && local > r.changedAt) continue;
        if (local !== undefined) this.syncJournal.delete(`${r.store}:${r.id}`);
        if (r.store === 'settings') {
          if (r.data) {
            const next = { ...CLONE(DEFAULT_SETTINGS), ...(r.data as Partial<Settings>) };
            // The pull lookback re-delivers the settings doc this device
            // just pushed. An echo changes nothing; applying it anyway
            // used to clear the undo stack, so Undo died after an
            // ordinary grade whenever a sync run landed in between
            // (#154).
            if (JSON.stringify(next) === JSON.stringify(this.settings)) continue;
            this.settings = next;
            this.queuePut('meta', 'settings', { key: 'settings', value: this.settings });
            applied++;
          }
        } else if (r.data === null) {
          if (!this.mapFor(r.store as StoreName).has(Number(r.id))) continue;
          this.remove(r.store as StoreName, Number(r.id));
          applied++;
          changedEntities = true;
        } else {
          const current = this.mapFor(r.store as StoreName).get(Number(r.id));
          // Echo of a row this device just pushed: identical content
          // changes nothing and must not clear the undo stack (#154).
          if (current !== undefined && JSON.stringify(current) === JSON.stringify(r.data)) continue;
          this.put(r.store as StoreName, r.data as { id: number });
          applied++;
          changedEntities = true;
        }
      }
    } finally {
      this.applyingRemote = false;
    }
    if (applied) {
      // Only a genuine entity change invalidates undo entries; a
      // settings pull, echo or remote, leaves them valid (#154).
      if (changedEntities) {
        this.undoStack = [];
        this.queueGeneration++;
      }
      this.emit();
    }
    return applied;
  }

  /**
   * Applies server-delivered review events idempotently, then rebuilds each
   * affected card from its complete local event history. The event store is
   * also the outbox; a pulled event is marked acknowledged in the same local
   * transaction as its derived card and revlog rows.
   */
  async applyReviewEvents(remoteEvents: readonly ReviewEvent[]): Promise<number> {
    const unique = new Map<string, ReviewEvent>();
    const payload = (event: ReviewEvent) => {
      const { delivery: _delivery, ...body } = event;
      return JSON.stringify(body);
    };
    for (const rawEvent of remoteEvents) {
      const event = this.migrateReviewEvent(rawEvent);
      if (
        event.v !== 3 ||
        !event.eventId ||
        (event.kind !== 'review' && event.kind !== 'manual') ||
        !event.cardUid ||
        event.baseState.uid !== event.cardUid ||
        event.result.card.uid !== event.cardUid ||
        !event.deckUid ||
        !event.deviceId ||
        !Number.isSafeInteger(event.deviceSequence) ||
        event.deviceSequence < 1 ||
        !Number.isSafeInteger(event.lamport) ||
        event.lamport < 1 ||
        !Number.isFinite(event.occurredAt) ||
        !Number.isSafeInteger(event.baseRev) ||
        event.baseRev < 0
      ) {
        throw new Error('A pulled review event has an invalid identity, sequence, timestamp, or schema version.');
      }
      if (
        (event.kind === 'review' &&
          (!event.sched || !Object.prototype.hasOwnProperty.call(event.sched, 'baseMemoryState') || event.rating < 1 || event.rating > 4 || !event.result.revlog)) ||
        (event.kind === 'review' &&
          (!event.sched!.schedVersion || !Number.isFinite(event.sched!.elapsedDays) || !Number.isSafeInteger(event.sched!.seedReps))) ||
        (event.kind === 'review' &&
          event.sched!.dueElapsedDays !== undefined &&
          (!Number.isSafeInteger(event.sched!.dueElapsedDays) || event.sched!.dueElapsedDays < 0)) ||
        (event.kind === 'manual' && (!event.manual || event.rating !== 0 || event.sched !== null)) ||
        (event.kind === 'manual' && !['forget', 'setDueDate', 'patch', 'delete'].includes(event.manual!.action)) ||
        (event.kind === 'review' && !['fsrs', 'sm2'].includes(event.sched!.scheduler)) ||
        (event.kind === 'review' &&
          event.sched!.loadBalancer !== undefined &&
          (!Array.isArray(event.sched!.loadBalancer.counts) ||
            event.sched!.loadBalancer.counts.some((n) => !Number.isSafeInteger(n) || n < 0) ||
            (event.sched!.loadBalancer.siblingDays !== undefined &&
              (!Array.isArray(event.sched!.loadBalancer.siblingDays) ||
                event.sched!.loadBalancer.siblingDays.some((n) => !Number.isSafeInteger(n) || n < 0))))) ||
        (event.result.revlog && (event.result.revlog.eventId !== event.eventId || event.result.revlog.deviceId !== event.deviceId || event.result.revlog.deviceSequence !== event.deviceSequence))
      ) {
        throw new Error(`Review event ${event.eventId} has an invalid operation or result envelope.`);
      }
      const duplicate = unique.get(event.eventId);
      if (duplicate && payload(duplicate) !== payload(event)) {
        throw new Error(`Conflicting payloads share review event ID ${event.eventId}.`);
      }
      if (!duplicate) unique.set(event.eventId, event);
    }
    if (!unique.size) return 0;

    let added = 0;
    this.applyingRemote = true;
    try {
      this.transact(
        'Apply review events',
        () => {
          for (const event of unique.values()) {
            const existing = this.events.get(event.eventId);
            if (existing && payload(existing) !== payload(event)) {
              throw new Error(`Conflicting payloads share review event ID ${event.eventId}.`);
            }
            if (!existing) added++;
            if (!existing || existing.delivery !== 'acked') {
              this.putEvent({ ...(existing ?? event), delivery: 'acked' });
            }
          }
          this.replayStoredEventsFor(new Set([...unique.values()].map((event) => event.cardUid)));
        },
        { undoable: false },
      );
    } finally {
      this.applyingRemote = false;
    }
    await this.flush();
    return added;
  }

  /** Replays already-stored events after cards or decks arrive in a later pull page. */
  async replayStoredEvents(): Promise<number> {
    let updated = 0;
    this.applyingRemote = true;
    try {
      this.transact(
        'Replay stored review events',
        () => {
          updated = this.replayStoredEventsFor(new Set([...this.events.values()].map((event) => event.cardUid)));
        },
        { undoable: false },
      );
    } finally {
      this.applyingRemote = false;
    }
    await this.flush();
    return updated;
  }

  /**
   * Deck uid -> numeric id for resolving review events. A review studied
   * on a fresh device before its first sync carries the deterministic
   * Default uid; if that sync then adopts a legacy random-uid Default
   * record, the event's deckUid no longer matches any local deck. The
   * deterministic uid can only ever mean deck id 1, so alias it there
   * when no deck carries it — otherwise replay and today's counters
   * would silently skip that review (#244).
   */
  private deckIdsByUid(): Map<string, number> {
    const map = new Map([...this.decks.values()].map((deck) => [deck.uid, deck.id]));
    if (!map.has(DEFAULT_DECK_UID) && this.decks.has(DEFAULT_DECK_ID)) {
      map.set(DEFAULT_DECK_UID, DEFAULT_DECK_ID);
    }
    return map;
  }

  private replayStoredEventsFor(cardUids: Set<string>): number {
    let updated = 0;
    const deckIdsByUid = this.deckIdsByUid();
    for (const uid of cardUids) {
      const events = [...this.events.values()].filter((event) => event.cardUid === uid);
      if (!events.length || events.some((event) => !deckIdsByUid.has(event.deckUid))) continue;
      const card = [...this.cards.values()].find((candidate) => candidate.uid === uid);
      if (!card) {
        if (this.materializeRevlogForDeletedCard(events)) updated++;
        continue;
      }
      const replay = replayReviewEvents(card, events, (event) => deckIdsByUid.get(event.deckUid)!);
      if (replay.schedVersionBlocked) this.schedVersionBlockedCards.add(uid);
      else this.schedVersionBlockedCards.delete(uid);
      if (replay.deleted) {
        this.remove('cards', card.id);
        if (!(this.cardsByNote.get(card.noteId)?.length)) this.remove('notes', card.noteId);
        updated++;
      } else if (JSON.stringify(replay.card) !== JSON.stringify(card)) {
        // The replay rev is deterministic from the event log; a re-pull
        // that replays the same log must not bump it. Without preserveRev,
        // stampIdentity would bump on every re-pull (incoming rev == stored
        // rev) and the rev would oscillate instead of converging.
        this.put('cards', replay.card, { preserveRev: true });
        updated++;
      }
      const existingByEventId = new Map([...this.revlog.values()].map((row) => [row.eventId, row]));
      for (const replayed of replay.revlogs) {
        const existing = existingByEventId.get(replayed.eventId);
        const row: Revlog = {
          ...replayed,
          id: existing?.id ?? this.newId(),
          cardId: card.id,
        };
        if (!existing || JSON.stringify(existing) !== JSON.stringify(row)) {
          this.put('revlog', row);
          existingByEventId.set(row.eventId, row);
        }
      }
      this.reconcileLeechTag(card, replay);
    }
    this.reconcileTodayCounters();
    return updated;
  }

  /**
   * Adds or removes the leech tag on a note from a card's replayed events.
   * A tag is removed only when a leech event for this card was compensated
   * by undo and no sibling card of the note still has an uncompensated
   * leech review; a manually-added tag survives when no leech event exists
   * for this card at all.
   */
  private reconcileLeechTag(card: Card, replay: ReplayResult) {
    const note = this.notes.get(card.noteId);
    if (!note) return;
    if (replay.leechEventIds.length) {
      if (!note.tags.some((tag) => tag.toLowerCase() === 'leech')) {
        const latestLeech = replay.leechEventIds
          .map((eventId) => this.events.get(eventId))
          .filter((event): event is ReviewEvent => !!event)
          .reduce((latest, event) => Math.max(latest, event.occurredAt), 0);
        this.put('notes', { ...note, tags: [...note.tags, 'leech'], mod: latestLeech || note.mod });
      }
      return;
    }
    if (!replay.compensatedLeechEventIds.length) return;
    if (!note.tags.some((tag) => tag.toLowerCase() === 'leech')) return;
    const compensated = compensatedEventIds([...this.events.values()]);
    const siblingHasLeech = [...this.events.values()].some((event) => {
      if (event.kind !== 'review' || !event.result.leech || compensated.has(event.eventId)) return false;
      const sibling = [...this.cards.values()].find((c) => c.uid === event.cardUid);
      return !!sibling && sibling.noteId === card.noteId && sibling.uid !== card.uid;
    });
    if (siblingHasLeech) return;
    const latestCompensated = replay.compensatedLeechEventIds
      .map((eventId) => this.events.get(eventId))
      .filter((event): event is ReviewEvent => !!event)
      .reduce((latest, event) => Math.max(latest, event.occurredAt), 0);
    this.put('notes', {
      ...note,
      tags: note.tags.filter((tag) => tag.toLowerCase() !== 'leech'),
      mod: latestCompensated || note.mod,
    });
  }

  /**
   * Replays one card's stored events and reconciles its leech tag. Used
   * after undo appends a compensation event; a divergent base state leaves
   * the tag for the next successful replay instead of failing the undo.
   */
  private reconcileLeechTagForCard(card: Card) {
    const deckIdsByUid = this.deckIdsByUid();
    const events = [...this.events.values()].filter((event) => event.cardUid === card.uid);
    if (!events.length || events.some((event) => !deckIdsByUid.has(event.deckUid))) return;
    try {
      const replay = replayReviewEvents(card, events, (event) => deckIdsByUid.get(event.deckUid)!);
      this.reconcileLeechTag(card, replay);
    } catch (error) {
      if (!(error instanceof ReplayBaseConflictError)) throw error;
    }
  }

  /**
   * Reconciles today's deck counters from the review event log (SYNC_TEST_PLAN
   * §3.2): a remote review increments the home deck's counters exactly as a
   * local answer would, so two devices that applied the same events agree on
   * today's counts. Derived only from today's review events (by occurredAt
   * day); New counts as newDone, Review and day-learning as revDone,
   * intraday Learning/Relearning as neither, matching answer().
   * Custom-study extras are preserved, and a deck
   * with no counted events today is reset to zero, which also repairs a
   * corrupted counter (§3.3).
   *
   * A review undone by a patch compensation (undoOfEventId) is excluded:
   * the review event stays in the append-only log, but the card is back in
   * its pre-review state and the undo already restored the deck counter, so
   * counting it again on replay would resurrect a count for an answer that
   * no longer stands. The compensated set is computed once per call from the
   * full log, reusing the same compensatedEventIds() replay.ts uses for
   * compensated leech reviews.
   *
   * Undo is one-way: undo() runs outside transact and pushes nothing onto
   * the undo stack, so there is no undo-of-undo operation and a compensated
   * review never counts again. To "redo" an undone answer, answer the card
   * again: that creates a fresh review event with a new eventId, which
   * counts normally while the original stays excluded.
   */
  /**
   * Counts today's review events once each: per deck (home deck plus
   * parents, as the deck screen shows) and as global totals (by home deck
   * only, so a review is never counted twice). The counted-through marker
   * is the last counted event in canonical Lamport order. Shared by
   * reconcileTodayCounters (local deck counters) and deriveTodayCounters
   * (the Firestore `counters/{day}` doc, §13.1).
   */
  private countTodayReviewEvents(): {
    counts: Map<number, { newDone: number; revDone: number }>;
    totals: { newDone: number; revDone: number };
    countedThrough: { lamport: number; deviceId: string; eventId: string } | null;
  } {
    const today = this.today;
    const rolloverHour = this.settings.rolloverHour;
    const deckIdsByUid = this.deckIdsByUid();
    const compensated = compensatedEventIds([...this.events.values()]);
    const counts = new Map<number, { newDone: number; revDone: number }>();
    const totals = { newDone: 0, revDone: 0 };
    let countedThrough: { lamport: number; deviceId: string; eventId: string } | null = null;
    const counted = orderByLamport(
      [...this.events.values()].filter((event) => {
        if (event.kind !== 'review') return false;
        if (compensated.has(event.eventId)) return false;
        if (dayOf(event.occurredAt, rolloverHour) !== today) return false;
        if (
          event.baseState.state !== CardState.New &&
          event.baseState.state !== CardState.Review &&
          !this.isDayLearning(event.baseState)
        )
          return false;
        return deckIdsByUid.has(event.deckUid) && this.decks.has(deckIdsByUid.get(event.deckUid)!);
      }),
    );
    for (const event of counted) {
      const deck = this.decks.get(deckIdsByUid.get(event.deckUid)!);
      if (!deck) continue;
      if (event.baseState.state === CardState.New) totals.newDone++;
      else totals.revDone++;
      for (const d of [deck, ...this.parentDecks(deck)]) {
        const c = counts.get(d.id) ?? { newDone: 0, revDone: 0 };
        if (event.baseState.state === CardState.New) c.newDone++;
        else c.revDone++;
        counts.set(d.id, c);
      }
      countedThrough = { lamport: event.lamport, deviceId: event.deviceId, eventId: event.eventId };
    }
    return { counts, totals, countedThrough };
  }

  private reconcileTodayCounters() {
    const { counts } = this.countTodayReviewEvents();
    for (const deck of this.decks.values()) {
      const t = this.deckToday(deck);
      const c = counts.get(deck.id) ?? { newDone: 0, revDone: 0 };
      if (t.newDone !== c.newDone || t.revDone !== c.revDone) {
        this.put('decks', { ...deck, today: { ...t, newDone: c.newDone, revDone: c.revDone } });
      }
    }
  }

  /**
   * Materializes revlog rows for a card whose row is gone (deleted locally
   * or by a synced delete). A review that arrived after the delete still
   * gets its revlog row: the event is stored in the log AND in the revlog
   * (history preserved) but is not applied to any live card, and the card
   * stays deleted (design §6.3.6, SYNC_TEST_PLAN §6.6). Rows are keyed by
   * eventId, so re-delivery adds nothing. Returns true when at least one
   * row was added or changed.
   *
   * The row needs a local numeric cardId. Prefer one already materialized
   * for this card; otherwise use the delete event's result.card.id — the
   * deleter's snapshot of the card, which is the local id when the delete
   * was made on this device. Never the review event's own card id: the
   * originator's numeric id is meaningless on this device.
   */
  private materializeRevlogForDeletedCard(events: ReviewEvent[]): boolean {
    const deleteEvent = events.find((event) => event.manual?.action === 'delete');
    if (!deleteEvent) return false;
    const existingByEventId = new Map([...this.revlog.values()].map((row) => [row.eventId, row]));
    const localCardId =
      events.map((event) => existingByEventId.get(event.eventId)).find((row): row is Revlog => !!row)?.cardId
      ?? deleteEvent.result.card.id;
    let materialized = false;
    for (const event of events) {
      const template = event.result.revlog;
      if (!template) continue;
      const existing = existingByEventId.get(event.eventId);
      const row: Revlog = {
        ...template,
        id: existing?.id ?? this.newId(),
        cardId: localCardId,
        occurredAt: event.occurredAt,
        eventId: event.eventId,
        deviceId: event.deviceId,
        deviceSequence: event.deviceSequence,
        v: template.v,
      };
      if (!existing || JSON.stringify(existing) !== JSON.stringify(row)) {
        this.put('revlog', row);
        existingByEventId.set(row.eventId, row);
        materialized = true;
      }
    }
    return materialized;
  }

  // ---------- time ----------

  get today(): number {
    return dayOf(this.clock(), this.settings.rolloverHour);
  }

  dayStart(day: number) {
    return dayStart(day, this.settings.rolloverHour);
  }

  /** Unburies cards buried on a previous day. */
  checkDayRollover() {
    const today = this.today;
    const toUnbury = [...this.cards.values()].filter((c) => c.buried && (c.buriedDay ?? 0) < today);
    if (!toUnbury.length) return;
    this.transact(
      'Unbury',
      () => {
        for (const c of toUnbury) {
          const baseState = CLONE(c);
          const now = this.clock();
          // The buriedDay key must be absent, not present-with-undefined (#149).
          const { buriedDay: _buriedDay, ...unburied } = c;
          this.put('cards', { ...unburied, buried: 0, mod: now });
          this.recordManualEvent(
            baseState,
            this.cards.get(c.id)!,
            { action: 'patch', patch: { buried: 0, buriedDay: null } },
            now,
          );
        }
      },
      { undoable: false },
    );
  }

  // ---------- decks ----------

  deckByName(name: string): Deck | undefined {
    const lower = name.toLowerCase();
    for (const d of this.decks.values()) if (d.name.toLowerCase() === lower) return d;
    return undefined;
  }

  sortedDecks(): Deck[] {
    return [...this.decks.values()].sort((a, b) => compareDeckNames(a.name, b.name));
  }

  childDecks(deck: Deck): Deck[] {
    const prefix = deck.name + '::';
    return this.sortedDecks().filter(
      (d) => d.name.startsWith(prefix) && !d.name.slice(prefix.length).includes('::'),
    );
  }

  /** The deck and all its descendants. */
  deckAndChildren(deckId: number): Deck[] {
    const deck = this.decks.get(deckId);
    if (!deck) return [];
    const prefix = deck.name + '::';
    return this.sortedDecks().filter((d) => d.id === deckId || d.name.startsWith(prefix));
  }

  parentDecks(deck: Deck): Deck[] {
    const parts = deck.name.split('::');
    const out: Deck[] = [];
    for (let i = parts.length - 1; i > 0; i--) {
      const p = this.deckByName(parts.slice(0, i).join('::'));
      if (p) out.push(p);
    }
    return out;
  }

  /** Finds or creates a deck by full name, creating missing parents. A
   * colour, when given, is stored on the leaf deck only; parents keep the
   * colour derived from their id. */
  getOrCreateDeck(name: string, configId = DEFAULT_CONFIG_ID, color?: string): Deck {
    const clean = name
      .split('::')
      .map((p) => p.trim())
      .filter(Boolean)
      .join('::');
    const existing = this.deckByName(clean);
    if (existing) return existing;
    return this.transact('Add deck', () => {
      const parts = clean.split('::');
      let deck: Deck | undefined;
      for (let i = 1; i <= parts.length; i++) {
        const n = parts.slice(0, i).join('::');
        deck = this.deckByName(n);
        if (!deck) {
          deck = {
            id: this.newId(),
            uid: newUuid(),
            rev: 1,
            v: SCHEMA_VERSION,
            name: n,
            configId,
            ...(i === parts.length && color ? { color } : {}),
            mod: this.clock(),
          };
          this.put('decks', deck);
        }
      }
      return deck!;
    });
  }

  renameDeck(deckId: number, newName: string) {
    const deck = this.decks.get(deckId);
    if (!deck) return;
    const clean = newName
      .split('::')
      .map((p) => p.trim())
      .filter(Boolean)
      .join('::');
    if (!clean || clean === deck.name) return;
    if (this.deckByName(clean)) throw new Error('A deck with that name already exists');
    this.transact('Rename deck', () => {
      const old = deck.name;
      for (const d of this.deckAndChildren(deckId)) {
        this.put('decks', { ...d, name: clean + d.name.slice(old.length), mod: this.clock() });
      }
      // Make sure parents exist.
      const parts = clean.split('::');
      for (let i = 1; i < parts.length; i++) this.getOrCreateDeck(parts.slice(0, i).join('::'));
    });
  }

  deleteDeck(deckId: number) {
    // Card deletion is final (see deleteCardsAndOrphanNotes), so the whole
    // deck delete is not undoable either: undo could not restore the cards.
    const subtree = this.deckAndChildren(deckId);
    const subtreeIds = new Set(subtree.map((d) => d.id));
    this.transact(
      'Delete deck',
      () => {
      // Empty filtered decks first, for the same reason as
      // beginDeckDelete: a home deck sorting after its filtered deck
      // would otherwise be deleted before the filtered deck empties into
      // it, stranding cards with a deckId pointing at a deleted deck.
      for (const d of subtree) if (d.dyn) this.emptyFiltered(d.id);
      // Cards owned by the subtree but claimed by a filtered deck outside
      // it would otherwise be left with a dead odid (#135): they belong
      // to the deleted deck, so they are deleted with it.
      const claimed = [...this.cards.values()].filter(
        (c) => c.odid !== undefined && subtreeIds.has(c.odid) && !subtreeIds.has(c.deckId),
      );
      this.deleteCardsAndOrphanNotes(claimed.map((c) => c.id));
      for (const d of [...subtree].reverse()) {
        const cards = [...this.cards.values()].filter((c) => c.deckId === d.id);
        this.deleteCardsAndOrphanNotes(cards.map((c) => c.id));
        if (d.id === DEFAULT_DECK_ID) {
          // The default deck is required by the collection, but it may have
          // been renamed by the user. Deleting it clears its cards and
          // descendants, then restores its canonical name so it does not
          // survive as an apparently deleted empty deck in pickers.
          if (d.name !== 'Default') {
            this.put('decks', { ...d, name: 'Default', mod: this.clock() });
          }
          continue;
        }
        this.remove('decks', d.id);
      }
      },
      { undoable: false },
    );
  }

  /**
   * Deck delete with Undo (#125): phase 1 of a two-phase delete. The deck
   * subtree leaves the live maps immediately, so every screen (Decks,
   * Browse, Stats, study) stops showing it at once, but no delete events
   * are recorded and nothing is journaled for sync yet — the delete is
   * not real until the Undo window expires. Returns false when the deck
   * does not exist or already has a pending delete.
   *
   * This is deliberately not the generic undo stack: the toast's Undo must
   * restore exactly this deck, never whatever unrelated action happens to
   * sit on top of the stack (the old menu's bug, #113).
   */
  beginDeckDelete(deckId: number): boolean {
    const subtree = this.deckAndChildren(deckId);
    if (!subtree.length || this.pendingDeckDeletes.has(deckId)) return false;
    const subtreeIds = new Set(subtree.map((d) => d.id));
    const cards = [...this.cards.values()].filter((c) => subtreeIds.has(c.deckId));
    // Cards owned by the subtree but claimed by a filtered deck outside
    // it: their deckId is the outside deck, so the filter above misses
    // them, and deleting without them would leave a dead odid (#135).
    // They stay live in that deck during the window and are resolved at
    // finalize (deleted with the deck) or cancel (restored to the deck).
    const claimedCards = [...this.cards.values()].filter(
      (c) => c.odid !== undefined && subtreeIds.has(c.odid) && !subtreeIds.has(c.deckId),
    );
    const noteIds = new Set([...cards, ...claimedCards].map((c) => c.noteId));
    const notes = [...noteIds].map((id) => this.notes.get(id)).filter((n): n is Note => !!n);
    const deletedCardIds: number[] = [];
    const orphanedNoteIds: number[] = [];
    const pending: PendingDeckDelete = {
      deckId,
      deletedAt: this.clock(),
      decks: subtree.map((d) => CLONE(d)),
      cards: cards.map((c) => CLONE(c)),
      notes: notes.map((n) => CLONE(n)),
      claimedCards: claimedCards.map((c) => CLONE(c)),
      deletedCardIds,
      orphanedNoteIds,
    };
    this.transact(
      'Delete deck',
      () => {
        // Empty every filtered deck in the subtree first. A filtered
        // deck's cards return home unconditionally, and a home deck that
        // sorts after the filtered deck would be deleted before it in the
        // reverse loop below; emptying first guarantees the returned cards
        // land in a live deck and are then deleted with it, instead of
        // being stranded with a deckId pointing at a deleted deck (#134
        // review: nested filtered deck inside a deleted parent).
        for (const d of subtree) if (d.dyn) this.emptyFiltered(d.id);
        for (const d of [...subtree].reverse()) {
          // Cards still in the deck after emptyFiltered are the ones this
          // delete destroys; a filtered deck's cards returned home instead.
          for (const c of [...this.cards.values()].filter((c) => c.deckId === d.id)) {
            // A card claimed by this deck whose home deck has its own
            // pending delete belongs to that delete, not this one (#135
            // review): the owning delete resolves it at finalize (deleted
            // with the deck) or cancel (restored home / to this deck).
            // Sweeping it here would remove it from the live maps while
            // the owning delete's finalize looks it up by a deck uid this
            // pending does not hold, so the card would vanish with no
            // delete event and no journal removal. Deleting a filtered
            // deck never deletes cards, so leaving it claimed is the
            // correct no-op for this delete.
            if (c.odid !== undefined && this.pendingDeckDeletes.has(c.odid)) continue;
            deletedCardIds.push(c.id);
            this.remove('cards', c.id, { journal: false });
          }
          if (d.id === DEFAULT_DECK_ID) {
            if (d.name !== 'Default') {
              this.put('decks', { ...d, name: 'Default', mod: this.clock() });
            }
            continue;
          }
          this.remove('decks', d.id, { journal: false });
        }
        for (const nid of noteIds) {
          if (!(this.cardsByNote.get(nid)?.length)) {
            orphanedNoteIds.push(nid);
            this.remove('notes', nid, { journal: false });
          }
        }
      },
      { undoable: false },
    );
    this.pendingDeckDeletes.set(deckId, pending);
    this.persistPendingDeckDeletes();
    this.pendingDeckDeleteTimers.set(deckId, setTimeout(() => this.finalizeDeckDelete(deckId), DELETE_UNDO_MS));
    return true;
  }

  /**
   * Cancels a pending deck delete (#125): restores the deck, its cards
   * (with scheduling state intact) and its notes from the snapshot. Only
   * records that are missing or differ from the snapshot are written back,
   * so a note shared with a surviving card is left alone. Returns false
   * when nothing was pending for this deck.
   */
  cancelDeckDelete(deckId: number): boolean {
    const pending = this.pendingDeckDeletes.get(deckId);
    if (!pending) return false;
    const timer = this.pendingDeckDeleteTimers.get(deckId);
    if (timer !== undefined) clearTimeout(timer);
    this.pendingDeckDeleteTimers.delete(deckId);
    this.pendingDeckDeletes.delete(deckId);
    this.persistPendingDeckDeletes();
    this.transact(
      'Restore deck',
      () => {
        for (const deck of pending.decks) this.restoreRecord('decks', deck);
        // A card this delete never removed that is missing live was deleted
        // outright during the window (or by another delete that finalized
        // first — #135 review: overlapping deletes, finalize-home then
        // cancel-filtered). Deletion is final; restoring it would
        // resurrect a card that already has a delete event.
        for (const card of pending.cards) {
          if (!this.cards.has(card.id) && this.hasManualDeleteEvent(card.uid)) continue;
          // A card whose note's type was deleted during the window must
          // not come back: the restored note would point at a type that
          // no longer exists (#45). Note-type deletion purges these
          // records from the snapshot itself; this is the last-resort
          // guard for any other path that removed the type.
          const note = this.notes.get(card.noteId) ?? pending.notes.find((n) => n.id === card.noteId);
          if (note && !this.notetypes.has(note.notetypeId)) continue;
          this.restoreRecord('cards', card);
        }
        // Claimed cards (#135) stayed live during the window, so unlike
        // the subtree cards they may have been acted on: re-homed, emptied
        // out of their filtered deck, or deleted outright.
        // - Deleted during the window: deletion is final; restoring it
        //   would resurrect a card that already has a delete event.
        // - Re-homed to a surviving deck: it belongs there now; leave it.
        // - Still owned by this subtree: put it back where the snapshot
        //   had it — the filtered deck it was claimed by — unless that
        //   deck was itself deleted during the window, in which case it
        //   returns home (the home deck was just restored above).
        //   A card already sitting in that placement is left alone, so a
        //   review answered during the window keeps its scheduling.
        const subtreeIds = new Set(pending.decks.map((d) => d.id));
        for (const snap of pending.claimedCards ?? []) {
          const live = this.cards.get(snap.id);
          if (!live) continue;
          const homeId = live.odid ?? live.deckId;
          if (homeId === undefined || !subtreeIds.has(homeId)) continue;
          const target = this.decks.has(snap.deckId) ? CLONE(snap) : this.returnHome(CLONE(snap));
          // Displacement is a deckId/odid change (emptied, or re-claimed
          // by another deck); odue alone is not compared, so a review
          // answered during the window keeps its scheduling.
          if (live.deckId !== target.deckId || live.odid !== target.odid) {
            this.put('cards', target);
          }
        }
        // A note that still exists live was never removed: a surviving
        // card references it. It needs no restoring, and restoring it
        // would clobber an edit made through that card during the window.
        // A note with no live card left referencing it was orphaned by a
        // delete that finalized first; restoring it would bring back a
        // note with no cards.
        for (const note of pending.notes) {
          if (!this.notetypes.has(note.notetypeId)) continue;
          if (!this.notes.has(note.id) && this.cardsByNote.get(note.id)?.length) this.restoreRecord('notes', note);
        }
      },
      { undoable: false },
    );
    return true;
  }

  private restoreRecord<T extends { id: number }>(store: StoreName, snapshot: T) {
    const live = this.mapFor(store).get(snapshot.id) as T | undefined;
    if (!live || JSON.stringify(live) !== JSON.stringify(snapshot)) {
      this.put(store, CLONE(snapshot));
    }
  }

  /** True when a manual 'delete' event already exists for this card uid: the card was deleted outright (or by another finalized deck delete) and a cancel must not resurrect it. */
  private hasManualDeleteEvent(cardUid: string): boolean {
    for (const event of this.events.values()) {
      if (event.cardUid === cardUid && event.manual?.action === 'delete') return true;
    }
    return false;
  }

  private persistPendingDeckDeletes() {
    this.queuePut('meta', 'pendingDeckDeletes', { key: 'pendingDeckDeletes', value: [...this.pendingDeckDeletes.values()] });
  }

  /**
   * Phase 2 of a deck delete (#125): makes a pending delete final. Records
   * exactly the manual 'delete' events and sync journal entries an
   * immediate delete would have recorded — same event shape, same
   * occurredAt (the confirm time) — so replay and the sync transport see
   * nothing different from a delete performed at confirm time. Returns
   * false when nothing was pending for this deck.
   */
  /**
   * Deck uid by deck id for one pending-delete snapshot (#125), used by
   * finalizeDeckDelete. The pending-delete lookup below reads the same
   * snapshot directly with a find, since it needs one deck, not the map.
   */
  private deckUidById(pending: PendingDeckDelete): Map<number, string> {
    return new Map(pending.decks.map((d) => [d.id, d.uid]));
  }

  /**
   * Deck uid for a deck id that is gone from the live maps because its
   * delete is pending (#141): the pending-delete snapshots hold the subtree
   * decks pre-delete. Undefined when no pending delete covers the deck.
   */
  private pendingDeckUid(deckId: number): string | undefined {
    for (const pending of this.pendingDeckDeletes.values()) {
      const deck = pending.decks.find((d) => d.id === deckId);
      if (deck) return deck.uid;
    }
    return undefined;
  }

  finalizeDeckDelete(deckId: number): boolean {
    const pending = this.pendingDeckDeletes.get(deckId);
    if (!pending) return false;
    const timer = this.pendingDeckDeleteTimers.get(deckId);
    if (timer !== undefined) clearTimeout(timer);
    this.pendingDeckDeleteTimers.delete(deckId);
    this.pendingDeckDeletes.delete(deckId);
    this.persistPendingDeckDeletes();
    const deckUidById = this.deckUidById(pending);
    const deletedCards = pending.cards
      .filter((c) => pending.deletedCardIds.includes(c.id))
      .sort((a, b) => a.uid.localeCompare(b.uid));
    this.transact(
      'Delete deck',
      () => {
        for (const c of deletedCards) {
          const deckUid = deckUidById.get(c.odid ?? c.deckId);
          if (!deckUid) continue;
          const revlog = this.addRevlog({
            cardId: c.id,
            occurredAt: pending.deletedAt,
            ease: 0,
            ivl: 0,
            lastIvl: c.ivl,
            factor: 0,
            time: 0,
            type: RevlogType.Manual,
          });
          this.recordManualEvent(CLONE(c), CLONE(c), { action: 'delete' }, pending.deletedAt, revlog, deckUid);
          this.journalRemoval('cards', c.id, c.uid);
        }
        // Claimed cards (#135): owned by the deleted subtree but still live
        // in a filtered deck outside it. Each one that still belongs to
        // the subtree is deleted exactly like a subtree card — same manual
        // delete event shape, same occurredAt, same journal removal — so
        // replay and the sync transport see nothing different from a
        // delete performed at confirm time. A card the user re-homed during
        // the window (its odid now points at a surviving deck) survives,
        // and one emptied into its dead home deck during the window is
        // deleted too: it has no home left.
        const subtreeIds = new Set(pending.decks.map((d) => d.id));
        const claimedNoteIds = new Set<number>();
        for (const snap of (pending.claimedCards ?? []).slice().sort((a, b) => a.uid.localeCompare(b.uid))) {
          const live = this.cards.get(snap.id);
          if (!live) continue;
          const homeId = live.odid ?? live.deckId;
          if (homeId === undefined || !subtreeIds.has(homeId)) continue;
          const deckUid = deckUidById.get(snap.odid ?? snap.deckId);
          if (!deckUid) continue;
          claimedNoteIds.add(live.noteId);
          const revlog = this.addRevlog({
            cardId: snap.id,
            occurredAt: pending.deletedAt,
            ease: 0,
            ivl: 0,
            lastIvl: snap.ivl,
            factor: 0,
            time: 0,
            type: RevlogType.Manual,
          });
          this.recordManualEvent(CLONE(snap), CLONE(snap), { action: 'delete' }, pending.deletedAt, revlog, deckUid);
          this.remove('cards', live.id, { journal: false });
          this.journalRemoval('cards', live.id, live.uid);
        }
        for (const nid of claimedNoteIds) {
          if (this.cardsByNote.get(nid)?.length) continue;
          const note = pending.notes.find((n) => n.id === nid) ?? this.notes.get(nid);
          if (!note) continue;
          this.remove('notes', nid, { journal: false });
          this.journalRemoval('notes', nid, note.uid);
        }
        for (const nid of pending.orphanedNoteIds) {
          const note = pending.notes.find((n) => n.id === nid);
          if (note) this.journalRemoval('notes', nid, note.uid);
        }
        for (const d of pending.decks) {
          if (d.id !== DEFAULT_DECK_ID) this.journalRemoval('decks', d.id, d.uid);
        }
        // A sync pull inside the Undo window can resurrect rows this delete
        // already removed (#64): the remote docs still exist (pushed before
        // the delete), and a pulled record cannot tell a deleted row from a
        // missing one. The sync side is already recorded above, so remove
        // any resurrected row again, local-only, and the next push sees the
        // deletion instead of an upsert. Only cards this delete actually
        // destroyed (deletedCardIds) are re-removed: a card another pending
        // delete owns, or one re-homed to a surviving deck during the
        // window, is left alone.
        for (const d of pending.decks) {
          if (d.id === DEFAULT_DECK_ID) continue;
          if (this.decks.has(d.id)) this.remove('decks', d.id, { journal: false });
        }
        for (const cid of pending.deletedCardIds) {
          const live = this.cards.get(cid);
          if (!live) continue;
          const homeId = live.odid ?? live.deckId;
          if (homeId === undefined || !subtreeIds.has(homeId)) continue;
          this.remove('cards', cid, { journal: false });
        }
      },
      { undoable: false },
    );
    return true;
  }

  setDeckCollapsed(deckId: number, collapsed: boolean) {
    const d = this.decks.get(deckId);
    if (d) this.transact('Collapse', () => this.put('decks', { ...d, collapsed }), { undoable: false });
  }

  configFor(deckId: number): DeckConfig {
    const deck = this.decks.get(deckId);
    return this.configs.get(deck?.configId ?? DEFAULT_CONFIG_ID) ?? this.configs.get(DEFAULT_CONFIG_ID)!;
  }

  configForCard(card: Card): DeckConfig {
    return this.configFor(card.odid ?? card.deckId);
  }

  /**
   * The desired retention that schedules a deck's cards (#183): the
   * deck's own override when set, otherwise its preset's value, as
   * Anki's `effective_desired_retention`. Only the deck itself is
   * consulted, never an ancestor. A stored override outside (0, 1)
   * is not a usable retention and reads as inherit.
   */
  effectiveDesiredRetention(deckId: number): number {
    const deck = this.decks.get(deckId);
    const override = deck?.desiredRetention;
    if (override !== undefined && Number.isFinite(override) && override > 0 && override < 1) {
      return override;
    }
    return this.configFor(deckId).desiredRetention;
  }

  /** Sets or clears (undefined) a deck's desired-retention override. */
  setDeckDesiredRetention(deckId: number, retention: number | undefined) {
    const deck = this.decks.get(deckId);
    if (!deck || deck.dyn) return;
    this.transact('Deck options', () => {
      const next = { ...deck, mod: this.clock() };
      // Clearing removes the key, so sync's wholesale deck replace and
      // the exporters see inherit, not a stale value (#149).
      if (retention === undefined) delete next.desiredRetention;
      else next.desiredRetention = retention;
      this.put('decks', next);
    });
  }

  saveConfig(conf: DeckConfig) {
    this.transact('Deck options', () => this.put('configs', { ...conf, mod: this.clock() }));
  }

  addConfig(name: string, base?: DeckConfig): DeckConfig {
    const conf: DeckConfig = {
      ...CLONE(base ?? { ...DEFAULT_CONFIG, id: 0, uid: newUuid(), rev: 1, v: SCHEMA_VERSION, name: '', mod: 0 }),
      id: this.newId(),
      // A cloned preset is a new entity: fresh uid and a fresh revision history.
      uid: newUuid(),
      rev: 1,
      name,
      mod: this.clock(),
    };
    this.transact('Add preset', () => this.put('configs', conf));
    return conf;
  }

  removeConfig(configId: number) {
    if (configId === DEFAULT_CONFIG_ID) return;
    this.transact('Remove preset', () => {
      for (const d of this.decks.values()) {
        if (d.configId === configId) this.put('decks', { ...d, configId: DEFAULT_CONFIG_ID });
      }
      this.remove('configs', configId);
    });
  }

  setDeckConfig(deckId: number, configId: number, includeChildren = false) {
    this.transact('Set preset', () => {
      const targets = includeChildren ? this.deckAndChildren(deckId) : [this.decks.get(deckId)!];
      for (const d of targets) if (!d.dyn) this.put('decks', { ...d, configId });
    });
  }

  saveDeck(deck: Deck) {
    this.transact('Edit deck', () => this.put('decks', { ...deck, mod: this.clock() }));
  }

  private deckToday(deck: Deck) {
    const today = this.today;
    if (deck.today?.day === today) return deck.today;
    return { day: today, newDone: 0, revDone: 0, newExtra: 0, revExtra: 0 };
  }

  /** Custom study: extend today's limits for a deck. */
  extendLimits(deckId: number, extraNew: number, extraRev: number) {
    const deck = this.decks.get(deckId);
    if (!deck) return;
    this.transact('Custom study', () => {
      const t = this.deckToday(deck);
      this.put('decks', {
        ...deck,
        today: { ...t, newExtra: t.newExtra + extraNew, revExtra: t.revExtra + extraRev },
      });
    });
  }

  // ---------- queues & counts ----------

  private deckCardIndex(): Map<number, Card[]> {
    if (this.cardsByDeck) return this.cardsByDeck;
    const m = new Map<number, Card[]>();
    for (const c of this.cards.values()) {
      const list = m.get(c.deckId);
      if (list) list.push(c);
      else m.set(c.deckId, [c]);
    }
    this.cardsByDeck = m;
    return m;
  }

  /**
   * Day-learning (Anki's DayLearn queue, interday learning): a
   * (re)learning card whose interval crossed rollover, stored due at a
   * day start (see scheduler learningInterval and the .apkg importer).
   * Anki gathers it with reviews against the review limit, mixes it into
   * the main queue, counts it in the learn count, and answering it counts
   * toward review stats. Intraday (re)learning (due at a timestamp within
   * the day) is none of those.
   */
  /**
   * The due that scheduling decisions see. A card gathered into a
   * filtered deck carries its presentation position in `due` (Anki:
   * -100000 + position, scheduler/filtered/card.rs) and its original
   * due in `odue`; once it is answered there, `odue` is cleared and
   * `due` is a real due again.
   */
  private effectiveDue(card: Card): number {
    return card.odid !== undefined && card.odue !== undefined ? card.odue : card.due;
  }

  /** A (re)learning card gathered into a filtered deck, not yet answered there. */
  private isGatheredLearning(card: Card): boolean {
    return (
      (card.state === CardState.Learning || card.state === CardState.Relearning) &&
      card.odid !== undefined &&
      card.odue !== undefined
    );
  }

  private isDayLearning(card: Card): boolean {
    if (card.state !== CardState.Learning && card.state !== CardState.Relearning) return false;
    const due = this.effectiveDue(card);
    return due === dayStart(dayOf(due, this.settings.rolloverHour), this.settings.rolloverHour);
  }

  /**
   * Orders gathered new cards for presentation (Anki `sort_new`,
   * queue/builder/sorting.rs). Input is gather order; 'template' is a
   * stable sort by template index, so all first-template cards come
   * before second-template cards with gather order kept inside each
   * template (#181). Random modes hash by card or note id with the day
   * as salt, so a rebuilt queue keeps the same approximate order.
   */
  private sortNewCards(cards: Card[], conf: DeckConfig): Card[] {
    const mode = conf.newSort ?? 'template';
    const today = this.today;
    switch (mode) {
      case 'none':
        return [...cards];
      case 'template':
        return [...cards].sort((a, b) => a.ord - b.ord);
      case 'templateRandom':
        return [...cards].sort(
          (a, b) => a.ord - b.ord || cmpBigInt(fnvHash([a.id, today]), fnvHash([b.id, today])),
        );
      case 'randomNoteTemplate':
        return [...cards].sort(
          (a, b) =>
            cmpBigInt(fnvHash([a.noteId, today]), fnvHash([b.noteId, today])) || a.ord - b.ord,
        );
      case 'randomCard':
        return [...cards].sort((a, b) => cmpBigInt(fnvHash([a.id, today]), fnvHash([b.id, today])));
    }
  }

  /**
   * Retrievability from the stored FSRS memory state only, as Anki's
   * `extract_fsrs_retrievability` sees it: no stored state reads as
   * null (SQLite NULL ordering), and elapsed time runs from the last
   * review, or from due minus interval when that is not stored.
   */
  private storedRetrievability(card: Card): number | null {
    if (card.stability === undefined) return null;
    const conf = this.configForCard(card);
    const w = normalizeWeights(conf.fsrsParams);
    const elapsedDays = card.lastReview
      ? Math.max(0, (this.clock() - card.lastReview) / 86_400_000)
      : Math.max(0, this.today - ((this.dueDay(card) ?? this.today) - card.ivl));
    return retrievability(w, elapsedDays, card.stability);
  }

  /**
   * Review-order comparator (Anki `review_order_sql`,
   * storage/card/mod.rs): the chosen key, then `fnvhash(id, mod)` as
   * the universal tie-break, so equal keys come in a stable shuffled
   * order rather than storage order. Null keys (no stored FSRS state)
   * sort as SQLite NULLs: first ascending, last descending.
   */
  private reviewComparator(deck: Deck, conf: DeckConfig): (a: Card, b: Card) => number {
    const order = conf.reviewSort ?? 'due';
    const fsrs = this.settings.scheduler === 'fsrs';
    const deckOrder = new Map(this.deckAndChildren(deck.id).map((d, i) => [d.id, i]));
    const dueDay = (c: Card) => this.dueDay(c) ?? 0;
    const deckIdx = (c: Card) => deckOrder.get(c.odid ?? c.deckId) ?? Number.MAX_SAFE_INTEGER;
    const nullsFirst = (x: number | null, y: number | null, dir: 1 | -1) => {
      if (x === null && y === null) return 0;
      if (x === null) return dir === 1 ? -1 : 1;
      if (y === null) return dir === 1 ? 1 : -1;
      return dir * (x - y);
    };
    const retrievabilityCache = new Map<number, number | null>();
    const storedR = (c: Card): number | null => {
      if (!retrievabilityCache.has(c.id)) retrievabilityCache.set(c.id, this.storedRetrievability(c));
      return retrievabilityCache.get(c.id)!;
    };
    const relativeOverdueness = (c: Card): number | null => {
      if (fsrs) {
        const r = storedR(c);
        if (r !== null) {
          const conf2 = this.configForCard(c);
          const decay = normalizeWeights(conf2.fsrsParams)[20];
          // Relative overdueness is measured against the retention the
          // card actually schedules at: home deck override first (#183).
          const desired = Math.max(0.0001, this.effectiveDesiredRetention(c.odid ?? c.deckId));
          return -(Math.pow(Math.max(0.0001, r), -1 / decay) - 1) / (Math.pow(desired, -1 / decay) - 1);
        }
        // FSRS data missing: Anki falls back to the SM-2 form below,
        // with elapsed days from due minus interval.
        const elapsed = Math.max(0, this.today - (dueDay(c) - c.ivl));
        return -(elapsed + 0.001) / Math.max(1, c.ivl);
      }
      return c.ivl === 0 ? null : -(1 + (this.today - dueDay(c) + 0.001) / c.ivl);
    };
    const tieCache = new Map<number, bigint>();
    const tie = (c: Card): bigint => {
      if (!tieCache.has(c.id)) tieCache.set(c.id, fnvHashSigned([c.id, Math.floor(c.mod / 1000)]));
      return tieCache.get(c.id)!;
    };
    return (a, b) => {
      let d = 0;
      switch (order) {
        case 'due':
          d = dueDay(a) - dueDay(b);
          break;
        case 'dayDeck':
          d = dueDay(a) - dueDay(b) || deckIdx(a) - deckIdx(b);
          break;
        case 'deckDay':
          d = deckIdx(a) - deckIdx(b) || dueDay(a) - dueDay(b);
          break;
        case 'ivlAsc':
          d = a.ivl - b.ivl;
          break;
        case 'ivlDesc':
          d = b.ivl - a.ivl;
          break;
        case 'easeAsc':
          // Lowest ease first; under FSRS that is highest difficulty.
          d = fsrs
            ? nullsFirst(a.difficulty ?? null, b.difficulty ?? null, -1)
            : a.ease - b.ease;
          break;
        case 'easeDesc':
          d = fsrs
            ? nullsFirst(a.difficulty ?? null, b.difficulty ?? null, 1)
            : b.ease - a.ease;
          break;
        case 'retrievabilityAsc':
          d = fsrs
            ? nullsFirst(storedR(a), storedR(b), 1)
            : dueDay(a) - dueDay(b);
          break;
        case 'retrievabilityDesc':
          d = fsrs
            ? nullsFirst(storedR(a), storedR(b), -1)
            : dueDay(a) - dueDay(b);
          break;
        case 'relativeOverdueness':
          d = nullsFirst(relativeOverdueness(a), relativeOverdueness(b), 1);
          break;
        case 'added':
          d = a.noteId - b.noteId || a.ord - b.ord;
          break;
        case 'reverseAdded':
          d = b.noteId - a.noteId || a.ord - b.ord;
          break;
        case 'random':
          d = 0;
          break;
      }
      if (d !== 0 && Number.isFinite(d)) return d;
      return cmpBigInt(tie(a), tie(b));
    };
  }

  private gather(deck: Deck, memo: Map<number, Gathered>, session?: StudySession): Gathered {
    const cached = memo.get(deck.id);
    if (cached) return cached;
    const today = this.today;
    const dayEnd = this.dayStart(today + 1);
    const conf = this.configFor(deck.id);
    const own = this.deckCardIndex().get(deck.id) ?? [];
    let news: Card[] = [];
    let reviews: Card[] = [];
    let dayLearn: Card[] = [];
    let learn: Card[] = [];

    if (deck.dyn && !deck.dyn.reschedule) {
      // Preview deck: every card is shown once; "again" holds it back briefly.
      for (const c of own) {
        if (c.suspended || c.buried) continue;
        const hold = session?.previewHold.get(c.id);
        if (hold !== undefined) learn.push({ ...c, due: hold });
        else if (c.state === CardState.New) news.push(c);
        else reviews.push(c);
      }
      learn.sort((a, b) => a.due - b.due);
      // Presentation follows the order chosen at rebuild, stored as the
      // position in `due` (#179).
      news.sort((a, b) => a.due - b.due);
      reviews.sort((a, b) => a.due - b.due);
      const r = {
        news,
        newsGather: news,
        reviews,
        learn,
        dayLearn: reviews.filter((c) => this.isGatheredLearning(c)),
      };
      memo.set(deck.id, r);
      return r;
    }

    for (const c of own) {
      if (c.suspended || c.buried) continue;
      if (c.state === CardState.New) news.push(c);
      else if (c.state === CardState.Review) {
        if (this.effectiveDue(c) <= today || (deck.dyn && c.odid !== undefined)) reviews.push(c);
      } else if (deck.dyn && this.isGatheredLearning(c)) {
        // Gathered into this filtered deck: it presents in rebuild
        // position order with the main queue, even when its original
        // due is in the future (later today or tomorrow), as in Anki
        // (#179). Answering it clears `odue`, and from then on it is
        // ordinary (re)learning below.
        reviews.push(c);
      } else if (this.isDayLearning(c)) {
        // Day-learning joins the main queue when due today or overdue
        // (in a filtered deck, whenever it was gathered into it).
        if (dayOf(this.effectiveDue(c), this.settings.rolloverHour) <= today || (deck.dyn && c.odid !== undefined)) {
          if (deck.dyn) reviews.push(c);
          else dayLearn.push(c);
        }
      } else if (c.due < dayEnd) learn.push(c);
    }

    // New-card gather order within this deck (Anki gathering.rs): by
    // position, except the random-notes priorities, which shuffle notes
    // within the deck with siblings consecutive. Random-cards and the
    // position priorities order the whole pool below.
    const gatherMode = newGatherOf(conf);
    const salt = Math.imul(today, 2654435761) >>> 0;
    if (!deck.dyn && (gatherMode === 'deckRandomNotes' || gatherMode === 'randomNotes')) {
      news.sort(
        (a, b) => cmpBigInt(fnvHashSigned([a.noteId, salt]), fnvHashSigned([b.noteId, salt])) || a.ord - b.ord,
      );
    } else if (!deck.dyn) {
      news.sort((a, b) => a.due - b.due || a.ord - b.ord);
    }

    for (const child of this.childDecks(deck)) {
      const g = this.gather(child, memo, session);
      news = news.concat(g.newsGather);
      // A filtered child's day-learning sits inside its reviews list;
      // split it back out so it is not counted or served twice.
      const childDay = new Set(g.dayLearn.map((c) => c.id));
      reviews = reviews.concat(child.dyn ? g.reviews.filter((c) => !childDay.has(c.id)) : g.reviews);
      dayLearn = dayLearn.concat(g.dayLearn);
      learn = learn.concat(g.learn);
    }

    if (deck.dyn) {
      // Presentation follows the order chosen at rebuild, stored as the
      // position in `due` (#179); the main queue merges the two lists
      // by that position. Day-learning from a normal subdeck joins the
      // reviews list, where filtered day-learning already sits.
      reviews = reviews.concat(dayLearn);
      news.sort((a, b) => a.due - b.due);
      reviews.sort((a, b) => a.due - b.due);
      learn.sort((a, b) => a.due - b.due);
      const r = {
        news,
        newsGather: news,
        reviews,
        learn,
        dayLearn: reviews.filter((c) => this.isDayLearning(c) || this.isGatheredLearning(c)),
      };
      memo.set(deck.id, r);
      return r;
    }

    // Pool-wide gather priorities reorder across subdecks; 'deck' and
    // 'deckRandomNotes' keep the deck-by-deck concatenation above
    // (preorder: this deck, then each subdeck subtree in name order).
    switch (gatherMode) {
      case 'lowestPosition':
        news.sort((a, b) => a.due - b.due || a.ord - b.ord);
        break;
      case 'highestPosition':
        news.sort((a, b) => b.due - a.due || a.ord - b.ord);
        break;
      case 'randomNotes':
        news.sort(
          (a, b) => cmpBigInt(fnvHashSigned([a.noteId, salt]), fnvHashSigned([b.noteId, salt])) || a.ord - b.ord,
        );
        break;
      case 'randomCards':
        news.sort((a, b) => cmpBigInt(fnvHashSigned([a.id, salt]), fnvHashSigned([b.id, salt])));
        break;
      default:
        break;
    }
    const cmpReview = this.reviewComparator(deck, conf);
    reviews.sort(cmpReview);
    dayLearn.sort(cmpReview);
    // Intraday learning: previously-attempted cards first, then due
    // time (Anki LearningQueueEntry::cmp_by_reps_then_due).
    learn.sort((a, b) => Number(a.reps === 0) - Number(b.reps === 0) || a.due - b.due);

    const t = this.deckToday(deck);
    const revLeft = Math.max(0, conf.revPerDay - t.revDone + t.revExtra);
    // Sibling burying at queue build, as in Anki: gathering runs
    // intraday learning, day-learning, review, then new. The first
    // sibling gathered registers its deck's bury mode (later siblings
    // OR theirs in); a later sibling is excluded when the mode
    // registered before it buries its queue, and excluded siblings do
    // not consume the daily limits, so replacements enter in their
    // place. Cards past a limit are not gathered and register nothing.
    // Selection follows gathering order (day-learning before reviews
    // against the review limit, new cards in gather order); the lists
    // keep their sorted order for presentation.
    const seen = new Map<number, { buryNew: boolean; buryReview: boolean; buryInterday: boolean }>();
    const register = (c: Card) => {
      const prev = seen.get(c.noteId);
      // Snapshot before OR-ing this card's own mode in: a card buries
      // future siblings, never itself. Anki's
      // get_and_update_bury_mode_for_note likewise returns a copy
      // made before updating the entry.
      const before = prev ? { ...prev } : undefined;
      const mode = this.configForCard(c);
      if (prev) {
        prev.buryNew ||= mode.buryNew;
        prev.buryReview ||= mode.buryReview;
        prev.buryInterday ||= mode.buryInterday;
      } else {
        seen.set(c.noteId, { buryNew: mode.buryNew, buryReview: mode.buryReview, buryInterday: mode.buryInterday });
      }
      return before;
    };
    for (const c of learn) register(c);
    const selected = new Set<number>();
    let revCount = 0;
    for (const c of [...dayLearn, ...reviews]) {
      if (revCount >= revLeft) break;
      const prev = register(c);
      const bury = prev && (this.isDayLearning(c) ? prev.buryInterday : prev.buryReview);
      if (!bury) {
        selected.add(c.id);
        revCount++;
      }
    }
    reviews = reviews.filter((c) => selected.has(c.id));
    dayLearn = dayLearn.filter((c) => selected.has(c.id));
    let newLeft = Math.max(0, conf.newPerDay - t.newDone + t.newExtra);
    if (!this.settings.newIgnoresReviewLimit) {
      newLeft = Math.min(newLeft, Math.max(0, revLeft - reviews.length - dayLearn.length));
    }
    selected.clear();
    let newCount = 0;
    for (const c of news) {
      if (newCount >= newLeft) break;
      const prev = register(c);
      if (!prev?.buryNew) {
        selected.add(c.id);
        newCount++;
      }
    }
    const newsGather = news.filter((c) => selected.has(c.id));
    const r = { news: this.sortNewCards(newsGather, conf), newsGather, reviews, learn, dayLearn };
    memo.set(deck.id, r);
    return r;
  }

  /**
   * Shown counts, as Anki: the learn count is intraday (re)learning due
   * within learn-ahead plus gathered day-learning; day-learning is not
   * also counted as review. A preview deck's held-back cards stay counted
   * as learn, as before.
   */
  private countsOf(deck: Deck, g: Gathered): Counts {
    const aheadUntil = this.clock() + this.settings.learnAheadMins * 60_000;
    const intraday =
      deck.dyn && !deck.dyn.reschedule ? g.learn.length : g.learn.filter((c) => c.due <= aheadUntil).length;
    return {
      new: g.news.length,
      learn: intraday + g.dayLearn.length,
      // In a filtered deck day-learning sits inside `reviews`; in a
      // normal deck it is its own list.
      review: deck.dyn ? g.reviews.length - g.dayLearn.length : g.reviews.length,
    };
  }

  /**
   * Builds the session's cached main queue from a fresh gather (#181):
   * day-learning merges with reviews under the interday mix, then new
   * cards merge under the new/review mix, both with Anki's intersperser
   * spacing fixed at build time. A filtered deck is one queue in
   * rebuild position order instead (#179).
   */
  private buildMainQueue(deck: Deck, g: Gathered): { id: number; queue: QueueKind }[] {
    if (deck.dyn) {
      const entries = [
        ...g.news.map((c) => ({ id: c.id, queue: 'new' as QueueKind, due: c.due })),
        ...g.reviews.map((c) => ({
          id: c.id,
          queue: (this.isDayLearning(c) || this.isGatheredLearning(c) ? 'learn' : 'review') as QueueKind,
          due: c.due,
        })),
      ];
      entries.sort((a, b) => a.due - b.due);
      return entries.map(({ id, queue }) => ({ id, queue }));
    }
    const conf = this.configFor(deck.id);
    const withDay = mergeMix(
      g.reviews.map((c) => ({ id: c.id, queue: 'review' as QueueKind })),
      g.dayLearn.map((c) => ({ id: c.id, queue: 'learn' as QueueKind })),
      conf.interdayMix ?? 'mix',
    );
    return mergeMix(
      withDay,
      g.news.map((c) => ({ id: c.id, queue: 'new' as QueueKind })),
      conf.newMix,
    );
  }

  /** The session queue, rebuilt when stale (day rollover or a queue-affecting operation). */
  private ensureQueue(session: StudySession, deck: Deck, g: Gathered): NonNullable<StudySession['queue']> {
    const q = session.queue;
    if (!q || q.generation !== this.queueGeneration || q.day !== this.today) {
      // A rebuilt queue gathers preview-returned home cards afresh;
      // their serve-once suppression belonged to the old queue.
      if (q) session.previewReturned.clear();
      session.queue = {
        generation: this.queueGeneration,
        day: this.today,
        entries: this.buildMainQueue(deck, g),
        index: 0,
      };
    }
    return session.queue!;
  }

  /**
   * Whether a cached main-queue entry can still be served. Answered,
   * buried, suspended, deleted, or moved cards drop out permanently;
   * replacements do not enter until the queue is rebuilt (#181).
   */
  private queueEntryEligible(
    deck: Deck,
    subtree: Set<number>,
    entry: { id: number; queue: QueueKind },
    session?: StudySession,
  ): boolean {
    // Served once as preview and returned home unrescheduled: the
    // entry is consumed even though the card itself is due again.
    if (session?.previewReturned.has(entry.id)) return false;
    const card = this.cards.get(entry.id);
    if (!card || card.suspended || card.buried) return false;
    // A card's current deck decides, not `odid` alone (#181): gathering
    // recurses into a filtered subdeck, so a card gathered into one
    // inside the studied subtree is counted and must be served, while a
    // card pulled out of the subtree into a filtered deck elsewhere has
    // its `deckId` outside the subtree and drops out.
    const inFilteredDescendant =
      !deck.dyn && subtree.has(card.deckId) && card.odid !== undefined && !!this.decks.get(card.deckId)?.dyn;
    if (deck.dyn) {
      if (card.deckId !== deck.id) return false;
    } else if (!subtree.has(card.deckId)) return false;
    switch (entry.queue) {
      case 'new':
        return card.state === CardState.New;
      case 'review':
        return (
          card.state === CardState.Review &&
          (deck.dyn
            ? card.odid !== undefined || !deck.dyn.reschedule
            : // Gathered into a filtered descendant: included whatever
              // its original due, as in that deck's own queue.
              inFilteredDescendant || this.effectiveDue(card) <= this.today)
        );
      case 'learn':
        // A day-learning card answered Again into a future day must
        // drop out, not re-serve from the cached queue.
        return (
          this.isGatheredLearning(card) ||
          (this.isDayLearning(card) &&
            dayOf(this.effectiveDue(card), this.settings.rolloverHour) <= this.today)
        );
    }
  }

  counts(deckId: number, session?: StudySession): Counts {
    const deck = this.decks.get(deckId);
    if (!deck) return { new: 0, learn: 0, review: 0 };
    const g = this.gather(deck, new Map(), session);
    if (!session || session.deckId !== deckId) return this.countsOf(deck, g);
    // In a study session the shown counts come from the cached queue,
    // as in Anki, so a replacement card that will not be served this
    // session is not counted either (#181). Intraday learning is fresh.
    const q = this.ensureQueue(session, deck, g);
    const subtree = new Set(this.deckAndChildren(deckId).map((d) => d.id));
    const out: Counts = { new: 0, learn: 0, review: 0 };
    for (let i = q.index; i < q.entries.length; i++) {
      const entry = q.entries[i];
      if (session.previewHold.has(entry.id)) continue;
      if (this.queueEntryEligible(deck, subtree, entry, session)) out[entry.queue]++;
    }
    const aheadUntil = this.clock() + this.settings.learnAheadMins * 60_000;
    // A preview-returned intraday-learning card is back home due now;
    // it is not counted again through the fresh learn list either.
    const learn = g.learn.filter((c) => !session.previewReturned.has(c.id));
    out.learn +=
      deck.dyn && !deck.dyn.reschedule ? learn.length : learn.filter((c) => c.due <= aheadUntil).length;
    return out;
  }

  deckTree(): DeckNode[] {
    const memo = new Map<number, Gathered>();
    const totals = new Map<number, number>();
    for (const c of this.cards.values()) totals.set(c.deckId, (totals.get(c.deckId) ?? 0) + 1);
    const roots = this.sortedDecks().filter((d) => !d.name.includes('::'));
    // Partition each root's gathered queue by home deck (#282). Gathering
    // from the root already applies the root's daily limits to the total
    // and each subdeck's limits to its draw, so the shares add up to the
    // root's counts. Classification mirrors countsOf: intraday learning
    // counts within learn-ahead (all of it in a preview deck) and
    // day-learning counts as learn, not review.
    const shares = new Map<number, Counts>();
    const share = (deckId: number, kind: keyof Counts) => {
      const c = shares.get(deckId) ?? { new: 0, learn: 0, review: 0 };
      c[kind]++;
      shares.set(deckId, c);
    };
    const aheadUntil = this.clock() + this.settings.learnAheadMins * 60_000;
    for (const root of roots) {
      const g = this.gather(root, memo);
      const dayLearnIds = new Set(g.dayLearn.map((c) => c.id));
      for (const c of g.news) share(c.deckId, 'new');
      const preview = root.dyn && !root.dyn.reschedule;
      for (const c of g.learn) if (preview || c.due <= aheadUntil) share(c.deckId, 'learn');
      // A filtered deck's day-learning sits inside its reviews list; a
      // normal deck's is its own list.
      for (const c of g.reviews) share(c.deckId, dayLearnIds.has(c.id) ? 'learn' : 'review');
      if (!root.dyn) for (const c of g.dayLearn) share(c.deckId, 'learn');
    }
    const build = (deck: Deck, depth: number): DeckNode => {
      const g = this.gather(deck, memo);
      const children = this.childDecks(deck).map((d) => build(d, depth + 1));
      const own = shares.get(deck.id) ?? { new: 0, learn: 0, review: 0 };
      const counts: Counts = { ...own };
      for (const child of children) {
        counts.new += child.counts.new;
        counts.learn += child.counts.learn;
        counts.review += child.counts.review;
      }
      return {
        deck,
        label: deck.name.split('::').pop()!,
        depth,
        children,
        counts,
        studyCounts: this.countsOf(deck, g),
        total: (totals.get(deck.id) ?? 0) + children.reduce((s, c) => s + c.total, 0),
      };
    };
    const tree = roots.map((d) => build(d, 0));
    // Hide the empty Default deck once other decks exist, as Anki does.
    return tree.filter((n) => !(n.deck.id === DEFAULT_DECK_ID && n.total === 0 && tree.length > 1));
  }

  startSession(deckId: number): StudySession {
    this.checkDayRollover();
    this.saveSettings({ currentDeckId: deckId });
    return {
      deckId,
      answered: 0,
      recalled: 0,
      previewHold: new Map(),
      previewReturned: new Set(),
      startedAt: this.clock(),
    };
  }

  nextCard(session: StudySession): NextCard {
    const deck = this.decks.get(session.deckId);
    if (!deck) return { kind: 'done' };
    if (session.queue && session.queue.day !== this.today) this.checkDayRollover();
    const now = this.clock();
    const g = this.gather(deck, new Map(), session);
    // Ensure the queue before serving fresh learning: a rebuild clears
    // preview-returned suppression, and that must take effect for the
    // learn list in this same call, not the next one.
    const q = this.ensureQueue(session, deck, g);
    // A preview-returned intraday-learning card is back home due now;
    // it does not re-enter through the fresh learn list.
    const learn = g.learn.filter((c) => !session.previewReturned.has(c.id));
    const notLast = (list: Card[]) =>
      list.length > 1 && list[0].id === session.lastCardId ? list[1] : list[0];

    const dueLearn = learn.filter((c) => c.due <= now);
    if (dueLearn.length) return { kind: 'card', card: this.cards.get(notLast(dueLearn).id)!, queue: 'learn' };

    // Serve the cached main queue in build order (#181). Permanently
    // ineligible head entries (answered, buried, suspended, deleted,
    // preview-returned) are dropped; a preview card held back after
    // Again is skipped for now and served from the learn list when
    // its hold expires.
    const subtree = new Set(this.deckAndChildren(deck.id).map((d) => d.id));
    while (
      q.index < q.entries.length &&
      !session.previewHold.has(q.entries[q.index].id) &&
      !this.queueEntryEligible(deck, subtree, q.entries[q.index], session)
    ) {
      q.index++;
    }
    for (let i = q.index; i < q.entries.length; i++) {
      const entry = q.entries[i];
      if (session.previewHold.has(entry.id)) continue;
      if (!this.queueEntryEligible(deck, subtree, entry, session)) continue;
      return { kind: 'card', card: this.cards.get(entry.id)!, queue: entry.queue };
    }

    const ahead = learn.filter((c) => c.due <= now + this.settings.learnAheadMins * 60_000);
    if (ahead.length) return { kind: 'card', card: this.cards.get(notLast(ahead).id)!, queue: 'learn' };
    if (learn.length) return { kind: 'wait', until: learn[0].due };
    return { kind: 'done' };
  }

  schedContext(card: Card): SchedContext {
    const preset = this.configForCard(card);
    // The home deck's desired-retention override wins over the preset
    // (#183), including while the card sits in a filtered deck, as in
    // Anki. Folding it into the conf here means previews, answering,
    // and the review event's pinned conf all carry the effective
    // value, so replay reproduces the interval exactly.
    const retention = this.effectiveDesiredRetention(card.odid ?? card.deckId);
    const conf = retention === preset.desiredRetention ? preset : { ...preset, desiredRetention: retention };
    return {
      now: this.clock(),
      today: this.today,
      rolloverHour: this.settings.rolloverHour,
      conf,
      scheduler: this.settings.scheduler,
      fuzz: this.settings.fuzz,
      fuzzSeed: card.uid,
      loadBalancer:
        this.settings.fuzz && this.settings.loadBalancer ? this.loadBalancerSnapshot(card, conf) : undefined,
    };
  }

  /**
   * Due-count snapshot for the load balancer (#176), mirroring Anki's
   * `LoadBalancer::new`: every card due in the next LOAD_BALANCE_DAYS
   * days counts toward its deck's preset, whatever its queue (suspended
   * and buried included); cards sitting in a filtered deck count
   * nowhere, since a filtered deck has no preset. New cards count by
   * their position value and day-learning cards by their due day, as
   * Anki's unfiltered due-range query sees them. Sibling days are the
   * answered note's due days across all presets, the card itself
   * included, and only when the preset buries review siblings.
   */
  private loadBalancerSnapshot(card: Card, conf: DeckConfig): LoadBalancerSnapshot {
    const today = this.today;
    if (!this.loadBalancerCache || this.loadBalancerCache.today !== today) {
      const countsByConfig = new Map<number, number[]>();
      const siblingDaysByNote = new Map<number, number[]>();
      for (const c of this.cards.values()) {
        const deck = this.decks.get(c.deckId);
        if (!deck || deck.dyn) continue;
        let dueDay: number;
        if (c.state === CardState.New || c.state === CardState.Review) dueDay = c.due;
        else if (this.isDayLearning(c)) dueDay = dayOf(c.due, this.settings.rolloverHour);
        else continue;
        const offset = dueDay - today;
        if (offset < 0 || offset >= LOAD_BALANCE_DAYS) continue;
        let counts = countsByConfig.get(deck.configId);
        if (!counts) countsByConfig.set(deck.configId, (counts = new Array(LOAD_BALANCE_DAYS).fill(0)));
        counts[offset]++;
        let days = siblingDaysByNote.get(c.noteId);
        if (!days) siblingDaysByNote.set(c.noteId, (days = []));
        if (!days.includes(offset)) days.push(offset);
      }
      this.loadBalancerCache = { today, countsByConfig, siblingDaysByNote };
    }
    const { countsByConfig, siblingDaysByNote } = this.loadBalancerCache;
    return {
      counts: [...(countsByConfig.get(conf.id) ?? new Array(LOAD_BALANCE_DAYS).fill(0))],
      siblingDays: conf.buryReview ? [...(siblingDaysByNote.get(card.noteId) ?? [])] : undefined,
    };
  }

  /**
   * First `limit` cards in the order a study session would serve them,
   * for the deck detail "Up next" list: due intraday learning first,
   * then the main queue as it would be built (#181: template-sorted
   * new cards interspersed with reviews and day-learning), then
   * learn-ahead. Builds the queue order without starting a session or
   * answering anything, so the preview never disturbs the real queue.
   */
  upNext(deckId: number, limit: number): { card: Card; queue: QueueKind }[] {
    const deck = this.decks.get(deckId);
    if (!deck) return [];
    const now = this.clock();
    const g = this.gather(deck, new Map());
    const out: { card: Card; queue: QueueKind }[] = [];
    for (const c of g.learn) {
      if (out.length >= limit) return out;
      if (c.due <= now) out.push({ card: c, queue: 'learn' });
    }
    for (const entry of this.buildMainQueue(deck, g)) {
      if (out.length >= limit) return out;
      const card = this.cards.get(entry.id);
      if (card) out.push({ card, queue: entry.queue });
    }
    for (const c of g.learn) {
      if (out.length >= limit) return out;
      if (c.due > now && c.due <= now + this.settings.learnAheadMins * 60_000) {
        out.push({ card: c, queue: 'learn' });
      }
    }
    return out;
  }

  isPreviewCard(card: Card): boolean {
    const d = this.decks.get(card.deckId);
    return !!d?.dyn && !d.dyn.reschedule;
  }

  /** What each rating would do; null for preview-mode cards. */
  previews(card: Card): Record<Rating, Outcome> | null {
    if (this.isPreviewCard(card)) return null;
    return nextStates(card, this.schedContext(card), this.revlogByCard.get(card.id) ?? []);
  }

  /**
   * Answers a card. `intentId` identifies the user tap (one id per card
   * showing, supplied by the study screen); a re-fired answer for the same
   * tap - double-tap, double keypress before the re-render - returns the
   * already-created event instead of writing a second revlog row. A genuine
   * second rating of the same card gets a new intent id and counts twice.
   * The review event's id is generated before the local mutation is applied.
   *
   * Durability: the mutation applies synchronously in memory, then this
   * awaits flush(), so the returned promise resolves only after the card,
   * revlog row, deck counters, and deviceSequence have committed to
   * IndexedDB in one write. The study screen advances without awaiting this
   * promise, so a slow disk never blocks the next card; the write itself is
   * issued here, with no 150 ms debounce window left behind.
   */
  async answer(cardId: number, rating: Rating, timeMs: number, session?: StudySession, intentId?: string): Promise<void> {
    const card = this.cards.get(cardId);
    if (!card) return;
    const intentKey = intentId === undefined ? undefined : `${cardId}:${intentId}`;
    if (intentKey !== undefined && this.answeredIntents.has(intentKey)) return;
    const eventId = newUuid();
    this.transact(
      'Answer',
      () => {
        const now = this.clock();
        const today = this.today;
        const deck = this.decks.get(card.deckId);
        if (session) {
          session.answered++;
          if (rating >= 3) session.recalled++;
          session.lastCardId = card.id;
        }
        if (deck?.dyn && !deck.dyn.reschedule) {
          this.addRevlog(
            {
              cardId,
              occurredAt: now,
              ease: rating,
              ivl: 0,
              lastIvl: card.ivl,
              // Anki marks non-rescheduling preview/cramming entries with factor 0.
              // This distinguishes them from early reviews in rescheduling filtered decks.
              factor: 0,
              time: timeMs,
              type: RevlogType.Filtered,
            },
            eventId,
            false,
          );
          if (rating === 1) session?.previewHold.set(card.id, now + 60_000);
          else {
            session?.previewHold.delete(card.id);
            const returned = this.returnHome({ ...card, mod: now });
            this.put('cards', returned);
            // Served from a preview descendant of the studied deck:
            // the card is home again unrescheduled and due, but this
            // session's queue entry is consumed. Studying the preview
            // deck itself needs no mark; its entries already drop out
            // when the card leaves the deck.
            if (session && session.deckId !== card.deckId && returned.deckId !== card.deckId) {
              session.previewReturned.add(card.id);
            }
          }
          return;
        }

        const sched = this.schedContext(card);
        sched.now = now;
        sched.today = today;
        // Pin the scheduler inputs this computation actually uses, so a
        // later replay reproduces it exactly even under concurrency or a
        // config change (§6.4).
        sched.elapsedDays = elapsedDays(card, { today, rolloverHour: sched.rolloverHour });
        sched.dueElapsedDays = dueElapsedDays(card, today);
        sched.seedReps = card.reps;
        const priorRevlogs = CLONE(this.revlogByCard.get(card.id) ?? []);
        const baseState = CLONE(card);
        const baseMemoryState =
          sched.scheduler === 'fsrs' && card.state !== CardState.New
            ? currentMemory(
                card,
                normalizeWeights(sched.conf.fsrsParams),
                sched.conf.historicalRetention ?? 0.9,
                priorRevlogs,
                sched,
              )
            : null;
        const outcome = nextStates(card, sched, priorRevlogs)[rating];
        let next = outcome.card;
        if (next.odid !== undefined) {
          // Clear the original due (so returnHome does not restore the
          // stale due over the new one): the key must be absent, not
          // present-with-undefined (#149).
          delete next.odue;
          if (next.state === CardState.Review) next = this.returnHome(next);
        }
        const revlog = this.addRevlog(
          {
            cardId,
            occurredAt: now,
            ease: rating,
            ivl: outcome.revlogIvl,
            lastIvl: outcome.lastIvl,
            factor: this.revlogFactor(next.difficulty, next.ease),
            time: timeMs,
            // The scheduler decides the kind from due-based elapsed (#174).
            type: outcome.revlogType,
            stability: next.stability,
            difficulty: next.difficulty,
          },
          eventId,
        );
        if (outcome.leech) {
          const note = this.notes.get(card.noteId);
          if (note && !note.tags.some((t) => t.toLowerCase() === 'leech')) {
            this.put('notes', { ...note, tags: [...note.tags, 'leech'], mod: now });
          }
          if (this.configForCard(card).leechAction === 'suspend') next.suspended = true;
        }
        this.put('cards', next);

        // Daily counters on the deck and its parents.
        const counted = this.decks.get(card.odid ?? card.deckId);
        // Day-learning counts toward review stats, as in Anki
        // (update_deck_stats_from_answer counts DayLearn as review);
        // intraday (re)learning counts toward neither limit.
        if (counted && (card.state === CardState.New || card.state === CardState.Review || this.isDayLearning(card))) {
          for (const d of [counted, ...this.parentDecks(counted)]) {
            const t = this.deckToday(d);
            const nt = { ...t };
            if (card.state === CardState.New) nt.newDone++;
            else nt.revDone++;
            this.put('decks', { ...d, today: nt });
          }
        }
        this.burySiblings(card);
        const finalCard = this.cards.get(card.id)!;
        // The home deck may be gone from the live maps while its delete
        // is pending (#141): resolve its uid from the snapshot so the
        // review event is attributed to the home deck, not the filtered
        // deck being studied. The study deck stays the last resort for a
        // card whose home deck is missing for any other reason.
        const homeDeckUid =
          this.decks.get(card.odid ?? card.deckId)?.uid ??
          this.pendingDeckUid(card.odid ?? card.deckId) ??
          deck?.uid;
        if (!homeDeckUid || revlog.deviceSequence === undefined) {
          throw new Error('Review event is missing stable deck or device identity');
        }
        this.putEvent({
          v: 3,
          eventId,
          kind: 'review',
          cardUid: card.uid,
          deckUid: homeDeckUid,
          deviceId: this.deviceId,
          deviceSequence: revlog.deviceSequence,
          lamport: this.tickLamport(),
          occurredAt: now,
          baseRev: card.rev,
          baseState,
          rating,
          timeMs,
          sched: {
            now,
            today,
            rolloverHour: sched.rolloverHour,
            conf: CLONE(sched.conf),
            scheduler: sched.scheduler,
            fuzz: sched.fuzz,
            fuzzSeed: sched.fuzzSeed ?? card.uid,
            baseMemoryState: baseMemoryState ? CLONE(baseMemoryState) : null,
            schedVersion: SCHED_VERSIONS[sched.scheduler],
            elapsedDays: sched.elapsedDays,
            dueElapsedDays: sched.dueElapsedDays,
            seedReps: sched.seedReps,
            // The balancer weighed collection state at answer time;
            // pinning the snapshot lets replay make the same pick.
            ...(sched.loadBalancer ? { loadBalancer: CLONE(sched.loadBalancer) } : {}),
          },
          result: { card: CLONE(finalCard), revlog: CLONE(revlog), leech: outcome.leech, schedVersion: SCHED_VERSIONS[sched.scheduler] },
          delivery: 'pending',
        });
      },
      { cardId, intentKey },
    );
    if (intentKey !== undefined) this.answeredIntents.set(intentKey, eventId);
    await this.flush();
  }

  private burySiblings(card: Card) {
    const conf = this.configForCard(card);
    if (!conf.buryNew && !conf.buryReview && !conf.buryInterday) return;
    const today = this.today;
    // Anki excludes queues gathered earlier than the answered card's
    // queue (intraday learning, day-learning, review, new): answering a
    // new card cannot bury review or day-learning siblings, and
    // answering a review cannot bury day-learning siblings. `card` is
    // the pre-answer state, as in Anki.
    const gatherOrd =
      card.state === CardState.New ? 3 : card.state === CardState.Review ? 2 : this.isDayLearning(card) ? 1 : 0;
    const buryReview = conf.buryReview && gatherOrd <= 2;
    const buryInterday = conf.buryInterday && gatherOrd <= 1;
    for (const sid of this.cardsByNote.get(card.noteId) ?? []) {
      if (sid === card.id) continue;
      const s = this.cards.get(sid)!;
      if (s.suspended || s.buried) continue;
      // Selection is by queue alone, with no due condition, as in Anki:
      // a review sibling due tomorrow and an overdue day-learning
      // sibling are buried too. Intraday learning siblings never are.
      const bury =
        (s.state === CardState.New && conf.buryNew) ||
        (s.state === CardState.Review && buryReview) ||
        (this.isDayLearning(s) && buryInterday);
      if (bury) {
        const baseState = CLONE(s);
        const next = { ...s, buried: 1 as const, buriedDay: today, mod: this.clock() };
        this.put('cards', next);
        this.recordManualEvent(baseState, this.cards.get(s.id)!, { action: 'patch', patch: { buried: 1, buriedDay: today } }, next.mod);
      }
    }
  }

  private returnHome(c: Card): Card {
    if (c.odid === undefined) return c;
    // The home deck is gone from the live maps (a pending delete removed
    // it and the delete has not finalized or been cancelled yet): leaving
    // the card in the filtered deck beats stranding it in a deck that does
    // not exist (#135). The pending delete resolves the card at
    // finalize (deleted with the deck) or cancel (restored to the deck).
    if (!this.decks.has(c.odid)) return c;
    const next = { ...c, deckId: c.odid };
    if (c.odue !== undefined) next.due = c.odue;
    delete next.odid;
    delete next.odue;
    return next;
  }

  /**
   * Revlog `factor` for an answer: Anki stores the shifted FSRS difficulty
   * ((D-1)/9 + 0.1) x 1000 when an FSRS memory state exists for the reviewed
   * card, else the ease factor x 1000. The SM-2 scheduler always takes the
   * ease branch, as before. `difficulty` is the post-answer difficulty on the
   * answer path, and the card's stored difficulty on the preview path (a
   * preview answer computes no new state).
   */
  private revlogFactor(difficulty: number | undefined, ease: number): number {
    if (this.settings.scheduler === 'fsrs' && difficulty !== undefined) {
      return Math.round(difficultyShifted(difficulty) * 1000);
    }
    return Math.round((ease || 0) * 1000);
  }

  /**
   * Records a review event. The eventId is generated before the local
   * mutation is applied (answer() passes its own); manual revlog rows get a
   * fresh one here. deviceSequence is incremented and persisted in meta in
   * the same flush batch as the revlog row, so the counter and the event land
   * in one IndexedDB transaction.
   */
  private addRevlog(
    r: Omit<Revlog, 'id' | 'eventId' | 'deviceId' | 'deviceSequence' | 'v'>,
    eventId = newUuid(),
    trackEvent = true,
  ): Revlog {
    let deviceSequence: number | undefined;
    if (trackEvent) {
      this.deviceSequence += 1;
      deviceSequence = this.deviceSequence;
      this.queuePut('meta', 'deviceSequence', { key: 'deviceSequence', value: this.deviceSequence });
    }
    const row: Revlog = {
      ...r,
      id: this.newId(),
      occurredAt: r.occurredAt ?? this.clock(),
      eventId,
      deviceId: this.deviceId,
      ...(deviceSequence === undefined ? {} : { deviceSequence }),
      v: SCHEMA_VERSION,
    };
    this.put('revlog', row);
    return row;
  }

  private recordManualEvent(
    baseState: Card,
    resultCard: Card,
    manual: NonNullable<ReviewEvent['manual']>,
    occurredAt: number,
    revlog?: Revlog,
    // Deck uid for the event. Defaults to the card's home deck in the live
    // maps; deck-delete finalization (#125) passes it from the snapshot
    // instead, because the deck record is already gone by then. While a
    // home-deck delete is pending (#141) the deck is gone from the live
    // maps too, so fall back to the pending-delete snapshot. Resolving
    // here, in the single funnel for all manual events, fixes every
    // caller at once: delete, bury, patch/edit, forget, set due date,
    // reschedule, day-rollover unbury, and undo compensation.
    deckUid?: string,
  ) {
    const homeDeckId = resultCard.odid ?? resultCard.deckId;
    const homeDeckUid =
      deckUid ?? this.decks.get(homeDeckId)?.uid ?? this.pendingDeckUid(homeDeckId);
    if (!homeDeckUid) throw new Error('Manual event is missing stable deck identity');
    const eventId = revlog?.eventId ?? newUuid();
    let deviceSequence = revlog?.deviceSequence;
    if (deviceSequence === undefined) {
      this.deviceSequence += 1;
      deviceSequence = this.deviceSequence;
      this.queuePut('meta', 'deviceSequence', { key: 'deviceSequence', value: this.deviceSequence });
    }
    this.putEvent({
      v: 3,
      eventId,
      kind: 'manual',
      cardUid: baseState.uid,
      deckUid: homeDeckUid,
      deviceId: this.deviceId,
      deviceSequence,
      lamport: this.tickLamport(),
      occurredAt,
      baseRev: baseState.rev,
      baseState: CLONE(baseState),
      rating: 0,
      timeMs: 0,
      sched: null,
      manual,
      result: { card: CLONE(resultCard), ...(revlog ? { revlog: CLONE(revlog) } : {}) },
      delivery: 'pending',
    });
  }

  // ---------- card actions ----------

  private cardOp(label: string, ids: number[], fn: (c: Card) => Card | null) {
    this.transact(label, () => {
      for (const id of ids) {
        const c = this.cards.get(id);
        if (!c) continue;
        const baseState = CLONE(c);
        const next = fn({ ...c });
        if (!next) continue;
        const now = this.clock();
        this.put('cards', { ...next, mod: now });
        const resultCard = this.cards.get(id)!;
        const patch: Extract<NonNullable<ReviewEvent['manual']>, { action: 'patch' }>['patch'] = {};
        for (const field of [
          'state', 'due', 'ivl', 'ease', 'reps', 'lapses', 'step', 'stability',
          'difficulty', 'lastReview', 'suspended', 'buried', 'buriedDay', 'flag',
        ] as const) {
          if (baseState[field] !== resultCard[field]) {
            (patch as Record<string, unknown>)[field] = resultCard[field] === undefined ? null : resultCard[field];
          }
        }
        const oldDeckUid = this.decks.get(baseState.odid ?? baseState.deckId)?.uid;
        const newDeckUid = this.decks.get(resultCard.odid ?? resultCard.deckId)?.uid;
        if (Object.keys(patch).length || oldDeckUid !== newDeckUid) {
          this.recordManualEvent(baseState, resultCard, { action: 'patch', patch }, now);
        }
      }
    });
  }

  siblings(cardId: number): number[] {
    const c = this.cards.get(cardId);
    return c ? [...(this.cardsByNote.get(c.noteId) ?? [])] : [];
  }

  cardsOfNote(noteId: number): Card[] {
    return (this.cardsByNote.get(noteId) ?? []).map((id) => this.cards.get(id)!).filter(Boolean);
  }

  bury(ids: number[]) {
    const today = this.today;
    this.cardOp('Bury', ids, (c) => ({ ...c, buried: 2, buriedDay: today }));
  }

  unbury(ids: number[]) {
    // The buriedDay key must be absent, not present-with-undefined (#149).
    this.cardOp('Unbury', ids, (c) => {
      const { buriedDay: _buriedDay, ...rest } = c;
      return { ...rest, buried: 0 };
    });
  }

  unburyDeck(deckId: number) {
    const deckIds = new Set(this.deckAndChildren(deckId).map((d) => d.id));
    this.unbury([...this.cards.values()].filter((c) => c.buried && deckIds.has(c.deckId)).map((c) => c.id));
  }

  setSuspended(ids: number[], suspended: boolean) {
    this.cardOp(suspended ? 'Suspend' : 'Unsuspend', ids, (c) => ({ ...c, suspended }));
  }

  setFlag(ids: number[], flag: number) {
    this.cardOp('Flag', ids, (c) => ({ ...c, flag }));
  }

  setDeck(ids: number[], deckId: number) {
    this.cardOp('Change deck', ids, (c) => (c.odid !== undefined ? { ...c, odid: deckId } : { ...c, deckId }));
  }

  /** Resets cards to new, placed at the end of the new queue. */
  forget(ids: number[], resetCounts = true) {
    this.transact('Forget', () => {
      let pos = this.nextNewPosition();
      for (const id of ids) {
        const c = this.cards.get(id);
        if (!c) continue;
        const baseState = CLONE(c);
        const newPosition = pos++;
        const now = this.clock();
        const next = {
          ...this.returnHome(c),
          state: CardState.New,
          due: newPosition,
          ivl: 0,
          ease: 0,
          step: 0,
          reps: resetCounts ? 0 : c.reps,
          lapses: resetCounts ? 0 : c.lapses,
          mod: now,
        };
        // A forgotten card has no FSRS state: the keys must be absent,
        // not present-with-undefined. An explicit `undefined` survives
        // structuredClone into every later event built from this card,
        // and Firestore rejects it, poisoning sync (#149).
        delete next.stability;
        delete next.difficulty;
        delete next.lastReview;
        this.put('cards', next);
        const revlog = this.addRevlog({
          cardId: id,
          occurredAt: now,
          ease: 0,
          ivl: 0,
          lastIvl: c.ivl,
          factor: 0,
          time: 0,
          type: RevlogType.Manual,
        });
        this.recordManualEvent(baseState, this.cards.get(id)!, { action: 'forget', resetCounts, newPosition }, now, revlog);
      }
    });
  }

  /** Sets the due date to `days` from today (review cards keep/adjust their interval). */
  setDueDate(ids: number[], days: number, changeIvl = false) {
    const today = this.today;
    this.transact('Set due date', () => {
      for (const id of ids) {
        const c = this.cards.get(id);
        if (!c) continue;
        const baseState = CLONE(c);
        const ivl = changeIvl || c.state !== CardState.Review ? Math.max(1, days) : c.ivl;
        const dueDay = today + days;
        const ease = c.ease || this.configForCard(c).startingEase;
        const now = this.clock();
        const next = {
          ...this.returnHome(c),
          state: CardState.Review,
          due: dueDay,
          ivl,
          ease,
          step: 0,
          mod: now,
        };
        this.put('cards', next);
        const revlog = this.addRevlog({
          cardId: id,
          occurredAt: now,
          ease: 0,
          ivl,
          lastIvl: c.ivl,
          factor: Math.round((c.ease || 2.5) * 1000),
          time: 0,
          type: RevlogType.Manual,
        });
        this.recordManualEvent(baseState, this.cards.get(id)!, { action: 'setDueDate', dueDay, interval: ivl, ease }, now, revlog);
      }
    });
  }

  /**
   * Reschedule-all (#46): recompute every review card in the preset from
   * its review history under the preset's current FSRS parameters and
   * desired retention, as Anki's "Reschedule cards on change" does.
   * Suspended cards are included; new/(re)learning cards keep their steps
   * and cards inside a filtered deck are skipped until they return home.
   * No fuzz, so the operation is deterministic and idempotent. Each
   * changed card records the usual manual patch event inside one undoable
   * transaction, so the mass change syncs and undoes like any card edit;
   * unchanged cards write nothing. Due can land in the past: the overdue
   * backlog is the honest result, as in Anki.
   */
  rescheduleAllFsrs(configId: number): { examined: number; changed: number } {
    const conf = this.configs.get(configId);
    if (!conf) return { examined: 0, changed: 0 };
    const w = normalizeWeights(conf.fsrsParams);
    const today = this.today;
    const rolloverHour = this.settings.rolloverHour;
    const targets = new Map<number, { due: number; ivl: number; stability: number; difficulty: number }>();
    let examined = 0;
    for (const card of this.cards.values()) {
      if (card.state !== CardState.Review || card.odid !== undefined) continue;
      if (this.configFor(card.deckId).id !== configId) continue;
      examined++;
      const revlogs = this.revlogByCard.get(card.id) ?? [];
      const mem =
        memoryFromRevlog(revlogs, w, conf.historicalRetention ?? 0.9, today, rolloverHour) ??
        (card.stability && card.difficulty
          ? { stability: card.stability, difficulty: card.difficulty }
          : memoryFromSm2(w, card.ivl, card.ease, conf.historicalRetention ?? 0.9));
      // Anchor to the last review the memory replay actually uses:
      // preview/cram rows (Filtered, factor 0) never reschedule, and
      // history before a forget/reset boundary is invalidated, matching
      // memoryFromRevlog. Anchoring to either would silently move the
      // card by a whole interval or undo a manual set-due-date.
      let lastDay: number | undefined;
      const ordered = orderByDeviceStream(revlogs);
      let start = 0;
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (ordered[i].type === RevlogType.Manual && ordered[i].factor === 0) {
          start = i + 1;
          break;
        }
      }
      for (const r of ordered.slice(start)) {
        if (r.ease < 1 || r.ease > 4 || r.type === RevlogType.Manual) continue;
        if (r.type === RevlogType.Filtered && r.factor === 0) continue;
        const day = dayOf(r.occurredAt ?? r.id, rolloverHour);
        if (lastDay === undefined || day > lastDay) lastDay = day;
      }
      // lastReview is only a fallback when there is no revlog at all:
      // with rows present it can point at exactly the preview or
      // pre-forget review the scan excluded (the importer sets it from
      // the latest rated row), so fall through to due - ivl instead.
      if (lastDay === undefined && revlogs.length === 0 && card.lastReview !== undefined) {
        lastDay = dayOf(card.lastReview, rolloverHour);
      }
      if (lastDay === undefined) lastDay = card.due - Math.max(1, card.ivl);
      const ivl = Math.min(conf.maxIvl, Math.max(1, Math.round(intervalFor(w, mem.stability, this.effectiveDesiredRetention(card.deckId)))));
      const due = lastDay + ivl;
      if (
        due !== card.due ||
        ivl !== card.ivl ||
        Math.abs(mem.stability - (card.stability ?? -1)) > 1e-9 ||
        Math.abs(mem.difficulty - (card.difficulty ?? -1)) > 1e-9
      ) {
        targets.set(card.id, { due, ivl, stability: mem.stability, difficulty: mem.difficulty });
      }
    }
    if (targets.size) {
      this.cardOp('Reschedule cards', [...targets.keys()], (c) => ({ ...c, ...targets.get(c.id)! }));
    }
    return { examined, changed: targets.size };
  }

  repositionNew(ids: number[], start: number, step = 1, shift = false) {
    this.transact('Reposition', () => {
      const uniqueIds = [...new Set(ids)];
      // A new card in a filtered deck holds its presentation position
      // in `due` (#179); repositioning must not overwrite it.
      const cards = uniqueIds
        .map((id) => this.cards.get(id)!)
        .filter((c) => c && c.state === CardState.New && c.odid === undefined);
      const updateDue = (card: Card, due: number) => {
        if (card.due === due) return;
        const baseState = CLONE(card);
        const now = this.clock();
        this.put('cards', { ...card, due, mod: now });
        this.recordManualEvent(baseState, this.cards.get(card.id)!, { action: 'patch', patch: { due } }, now);
      };
      if (shift) {
        const span = cards.length * step;
        for (const c of this.cards.values()) {
          if (c.state === CardState.New && c.odid === undefined && c.due >= start && !uniqueIds.includes(c.id)) {
            updateDue(c, c.due + span);
          }
        }
      }
      cards.sort((a, b) => a.due - b.due).forEach((c, i) => updateDue(c, start + i * step));
    });
  }

  /**
   * Position for a newly generated note's cards (#181): the next
   * sequential position, or, under the preset's random insertion order,
   * a deterministic random position in Anki's range
   * `1..max(1000, nextPosition)` (notetype/cardgen.rs
   * `random_position`, seeded by the next position). Siblings share
   * the position, as in Anki.
   */
  private insertPosition(deckId: number): number {
    const next = this.nextNewPosition();
    if (this.configFor(deckId).newOrder !== 'random') return next;
    const range = Math.max(1000, next) - 1;
    return 1 + Number(fnvHash([next]) % BigInt(range));
  }

  nextNewPosition(): number {
    let max = 0;
    for (const c of this.cards.values()) {
      const due = c.odue ?? c.due;
      if (c.state === CardState.New && due > max) max = due;
    }
    return max + 1;
  }

  deleteCardsAndOrphanNotes(cardIds: number[], opts: { preserveNotes?: boolean } = {}) {
    // Deletion is final (design §6.3.6): there is no un-delete op. Each card
    // records one manual 'delete' event, in card-UID order, so the delete
    // syncs to other devices and no later review resurrects the card. The
    // card's review events and revlog rows are preserved as history.
    // Duplicate ids are removed first, so one card never records two
    // delete events (and two Manual revlog rows) for the same card.
    // Note and content edits are record changes outside the event log: they
    // do not affect replay, and a delete never carries note content.
    const cards = [...new Set(cardIds)]
      .map((id) => this.cards.get(id))
      .filter((c): c is Card => !!c)
      .sort((a, b) => a.uid.localeCompare(b.uid));
    if (!cards.length) return;
    this.transact(
      'Delete',
      () => {
        const notes = new Set<number>();
        const now = this.clock();
        for (const c of cards) {
          notes.add(c.noteId);
          const baseState = CLONE(c);
          const revlog = this.addRevlog({
            cardId: c.id,
            occurredAt: now,
            ease: 0,
            ivl: 0,
            lastIvl: c.ivl,
            factor: 0,
            time: 0,
            type: RevlogType.Manual,
          });
          this.recordManualEvent(baseState, baseState, { action: 'delete' }, now, revlog);
          this.remove('cards', c.id);
        }
        // Card-type removal deletes generated cards but keeps their notes,
        // even when a note has no card left for any remaining template.
        if (!opts.preserveNotes) {
          for (const nid of notes) if (!(this.cardsByNote.get(nid)?.length)) this.remove('notes', nid);
        }
      },
      { undoable: false },
    );
  }

  deleteNotes(noteIds: number[]) {
    this.transact(
      'Delete notes',
      () => {
        const cardIds = noteIds.flatMap((n) => this.cardsByNote.get(n) ?? []);
        this.deleteCardsAndOrphanNotes(cardIds);
        for (const n of noteIds) this.remove('notes', n);
      },
      { undoable: false },
    );
  }

  // ---------- notes ----------

  hasTag(noteId: number, tag: string) {
    return !!this.notes.get(noteId)?.tags.some((t) => t.toLowerCase() === tag.toLowerCase());
  }

  toggleMark(noteId: number) {
    const note = this.notes.get(noteId);
    if (!note) return;
    const marked = this.hasTag(noteId, 'marked');
    const tags = marked ? note.tags.filter((t) => t.toLowerCase() !== 'marked') : [...note.tags, 'marked'];
    this.transact(marked ? 'Unmark' : 'Mark', () => this.put('notes', { ...note, tags, mod: this.clock() }));
  }

  addNote(notetypeId: number, fields: string[], tags: string[], deckId: number, guid?: string): Note {
    const nt = this.notetypes.get(notetypeId);
    if (!nt) throw new Error('Unknown note type');
    const ords = cardOrdinals(nt, fields);
    if (!ords.length) {
      throw new Error(
        isImageOcclusionNotetype(nt)
          ? 'Draw at least one mask on the image, so a card is generated'
          : nt.kind === 'cloze'
            ? 'Cloze notes need at least one deletion like {{c1::text}}'
            : 'The first field is empty, so no cards would be generated',
      );
    }
    return this.transact('Add note', () => {
      const now = this.clock();
      const note: Note = {
        id: this.newId(),
        uid: newUuid(),
        rev: 1,
        v: SCHEMA_VERSION,
        guid: guid ?? randomGuid(),
        notetypeId,
        fields: [...fields],
        tags: normalizeTags(tags),
        mod: now,
      };
      this.put('notes', note);
      const pos = this.insertPosition(deckId);
      for (const ord of ords) this.put('cards', this.newCard(note.id, deckId, ord, pos));
      return note;
    });
  }

  newCard(noteId: number, deckId: number, ord: number, pos: number): Card {
    return {
      id: this.newId(),
      uid: newUuid(),
      rev: 1,
      v: SCHEMA_VERSION,
      noteId,
      deckId,
      ord,
      state: CardState.New,
      due: pos,
      ivl: 0,
      ease: 0,
      reps: 0,
      lapses: 0,
      step: 0,
      suspended: false,
      buried: 0,
      flag: 0,
      mod: this.clock(),
    };
  }

  /**
   * Saves edited fields/tags, generates any newly required cards, and
   * removes cloze cards whose cloze number no longer exists in the
   * fields (#217: deleting an image occlusion mask, or a cloze
   * deletion, left its generated card behind as an orphan). Removal
   * goes through deleteCardsAndOrphanNotes, so each orphan records a
   * manual 'delete' event and a deleted-uid tombstone and the deletion
   * syncs; review history rows are preserved. Card deletion is final,
   * so an edit that removes cards is not undoable and earlier undo
   * history is cleared, like changeNotetype: a stale before-image must
   * not restore fields whose card is gone. Standard notes are exempt:
   * emptying a field keeps its cards, as before.
   *
   * `reconcileCards: false` skips card generation and orphan removal
   * entirely, for bulk field-array maintenance that is not a note
   * save: adding a field to a note type rewrites every note of the
   * type inside one undoable transaction, and must not silently
   * delete pre-existing orphan cards across the whole type (or break
   * that transaction's undo). Orphans are removed on the next actual
   * save of the note.
   */
  updateNote(note: Note, deckIdForNewCards?: number, opts: { reconcileCards?: boolean } = {}) {
    const reconcile = opts.reconcileCards !== false;
    // Capture the type-change exemption before the note is saved: once
    // put() lands, the stored type equals the incoming type and the
    // exemption would no longer be visible to generateMissingCards.
    const stored = this.notes.get(note.id);
    const typeChanging = !!stored && stored.notetypeId !== note.notetypeId;
    const deletesCards = reconcile && !typeChanging && this.orphanedClozeCards(note).length > 0;
    const outermost = !this.op;
    if (deletesCards && this.op) {
      // Nested inside another transaction: that transaction must not
      // become undoable, and earlier history is already stale.
      this.op.nonUndoable = true;
      this.undoStack = [];
    }
    this.transact(
      'Edit note',
      () => {
        const clean = { ...note, tags: normalizeTags(note.tags), mod: this.clock() };
        this.put('notes', clean);
        if (reconcile) this.generateMissingCards(clean, deckIdForNewCards, !typeChanging);
      },
      { undoable: !deletesCards },
    );
    if (deletesCards && outermost) this.undoStack = [];
  }

  /**
   * Cards of a cloze-kind note (cloze and image occlusion alike) whose
   * ordinal has no cloze number in the note's fields. Ordinals stay
   * tied to cloze numbers, as in Anki: deleting c2 leaves c1 and c3
   * with their own scheduling, and nothing is renumbered. A note whose
   * type is being changed by the caller is exempt, but that exemption
   * is the caller's to apply: updateNote captures it before saving and
   * threads it through generateMissingCards, because once the note is
   * stored the type change is no longer visible here. This check
   * itself is purely fields-versus-cards, so it gives the same answer
   * before and after the save, including for a note not currently
   * stored whose cards are.
   */
  private orphanedClozeCards(note: Note): Card[] {
    const nt = this.notetypes.get(note.notetypeId);
    if (!nt || nt.kind !== 'cloze') return [];
    const valid = new Set(cardOrdinals(nt, note.fields));
    return this.cardsOfNote(note.id).filter((c) => !valid.has(c.ord));
  }

  private generateMissingCards(note: Note, deckId?: number, deleteOrphans = true) {
    const nt = this.notetypes.get(note.notetypeId);
    if (!nt) return;
    const existing = this.cardsOfNote(note.id);
    // Capture the deck before any orphan removal: a renumbered note
    // (c1 becomes c2) deletes its only card and generates the new one
    // in the same deck.
    const target = deckId ?? existing[0]?.odid ?? existing[0]?.deckId ?? DEFAULT_DECK_ID;
    const orphans = deleteOrphans ? this.orphanedClozeCards(note) : [];
    if (orphans.length) {
      this.deleteCardsAndOrphanNotes(
        orphans.map((c) => c.id),
        { preserveNotes: true },
      );
    }
    const have = new Set(this.cardsOfNote(note.id).map((c) => c.ord));
    let pos = 0;
    for (const ord of cardOrdinals(nt, note.fields)) {
      if (have.has(ord)) continue;
      if (!pos) pos = this.insertPosition(target);
      this.put('cards', this.newCard(note.id, target, ord, pos));
    }
  }

  /**
   * Plans a note-type change without applying it, so the UI can state
   * exactly what will happen before the user confirms. Throws with a
   * user-facing message when the change is not allowed.
   */
  private planChangeNotetype(
    noteIds: number[],
    newNtId: number,
    fieldMap: (number | null)[],
    cardMap?: (number | null)[],
  ) {
    const target = this.notetypes.get(newNtId);
    if (!target) throw new Error('Unknown note type');
    const ids = [...new Set(noteIds)];
    if (!ids.length) throw new Error('No notes selected');
    const notes = ids.map((id) => {
      const note = this.notes.get(id);
      if (!note) throw new Error('Unknown note');
      return note;
    });
    const sourceId = notes[0].notetypeId;
    if (notes.some((n) => n.notetypeId !== sourceId)) {
      throw new Error('All selected notes must share one note type');
    }
    if (sourceId === newNtId) throw new Error('Notes already have that note type');
    const source = this.notetypes.get(sourceId);
    if (!source) throw new Error('Unknown note type');
    // Cloze cards are generated by cloze number, not by card template,
    // so a cloze/standard conversion has no honest card mapping: every
    // existing card is deleted and the new type's cards are generated
    // fresh, as in Anki. Scheduling does not carry across.
    const crossKind = source.kind !== target.kind;
    if (fieldMap.length !== target.fields.length) throw new Error('Field mapping does not match the new note type');
    for (const src of fieldMap) {
      if (src !== null && (!Number.isInteger(src) || src < 0 || src >= source.fields.length)) {
        throw new Error('Field mapping refers to an unknown field');
      }
    }
    let map: (number | null)[];
    if (crossKind || target.kind === 'cloze') {
      if (cardMap !== undefined) {
        throw new Error(
          crossKind
            ? 'Cloze and standard cards cannot be mapped to each other; there is no card mapping'
            : 'Cloze cards keep their cloze number; there is no card mapping',
        );
      }
      map = [];
    } else {
      map = cardMap ?? target.templates.map((_, i) => (i < source.templates.length ? i : null));
      if (map.length !== target.templates.length) throw new Error('Card mapping does not match the new note type');
      const claimed = new Set<number>();
      for (const src of map) {
        if (src === null) continue;
        if (!Number.isInteger(src) || src < 0 || src >= source.templates.length) {
          throw new Error('Card mapping refers to an unknown card type');
        }
        if (claimed.has(src)) throw new Error('Two card types cannot keep the same card');
        claimed.add(src);
      }
    }
    const plans = notes.map((note) => {
      const fields = fieldMap.map((src) => (src === null ? '' : note.fields[src] ?? ''));
      const valid = new Set(cardOrdinals(target, fields));
      const existing = this.cardsOfNote(note.id);
      // New cards join the deck the note's cards already live in, even
      // when every existing card is about to be deleted.
      const deckId = existing[0]?.odid ?? existing[0]?.deckId ?? DEFAULT_DECK_ID;
      const targetOrdBySourceOrd = new Map<number, number>();
      if (crossKind) {
        // No survivors: all existing cards are doomed below and every
        // valid ordinal of the new type is generated fresh.
      } else if (target.kind === 'cloze') {
        for (const ord of valid) targetOrdBySourceOrd.set(ord, ord);
      } else {
        map.forEach((src, targetOrd) => {
          if (src !== null && valid.has(targetOrd)) targetOrdBySourceOrd.set(src, targetOrd);
        });
      }
      const survivors: { card: Card; ord: number }[] = [];
      const doomed: Card[] = [];
      const keptOrds = new Set<number>();
      for (const card of existing) {
        const ord = targetOrdBySourceOrd.get(card.ord);
        if (ord !== undefined && !keptOrds.has(ord)) {
          survivors.push({ card, ord });
          keptOrds.add(ord);
        } else {
          doomed.push(card);
        }
      }
      const createdOrds = [...valid].filter((ord) => !keptOrds.has(ord));
      return { note, fields, deckId, survivors, doomed, createdOrds };
    });
    return { source, target, plans };
  }

  /** Counts what changeNotetype would do, for the confirmation UI. */
  previewChangeNotetype(
    noteIds: number[],
    newNtId: number,
    fieldMap: (number | null)[],
    cardMap?: (number | null)[],
  ) {
    const { plans } = this.planChangeNotetype(noteIds, newNtId, fieldMap, cardMap);
    return this.summarizeChangeNotetype(plans);
  }

  private summarizeChangeNotetype(plans: ReturnType<Collection['planChangeNotetype']>['plans']) {
    const doomed = plans.flatMap((p) => p.doomed);
    return {
      notes: plans.length,
      keptCards: plans.reduce((n, p) => n + p.survivors.length, 0),
      deletedCards: doomed.length,
      deletedReviewedCards: doomed.filter((c) => c.reps > 0).length,
      createdCards: plans.reduce((n, p) => n + p.createdOrds.length, 0),
      notesWithNoCards: plans.filter((p) => p.survivors.length + p.createdOrds.length === 0).length,
    };
  }

  /**
   * Changes existing notes to another note type. fieldMap maps each new
   * field to a source field index (or null for blank); cardMap maps each
   * new card template to the source template whose card (and scheduling)
   * it keeps (or null to start fresh), defaulting to the same ordinal.
   * Cards not kept — unmapped templates, and mapped templates whose
   * front renders empty for the mapped fields — are deleted through
   * deleteCardsAndOrphanNotes, so each records a delete event and the
   * deletion syncs; review history rows are preserved. Missing cards
   * are generated new. Cloze-to-cloze keeps cards by cloze number.
   * Cloze/standard conversion takes no cardMap: cloze cards are
   * generated by cloze number rather than template, so every existing
   * card is deleted (journaled, as above) and the new type's cards
   * are generated fresh in the note's own deck; scheduling does not
   * carry across, matching Anki.
   * Destructive and final like field/card-type removal: not undoable,
   * and earlier undo history is cleared, because stale before-images
   * would restore field arrays and card ordinals that no longer align
   * with the notes' type. Notes, kept/renumbered cards, generated
   * cards, and card deletions all journal as record changes.
   */
  changeNotetype(noteIds: number[], newNtId: number, fieldMap: (number | null)[], cardMap?: (number | null)[]) {
    const { plans } = this.planChangeNotetype(noteIds, newNtId, fieldMap, cardMap);
    const summary = this.summarizeChangeNotetype(plans);
    this.transact(
      'Change note type',
      () => {
        for (const plan of plans) {
          this.put('notes', { ...plan.note, notetypeId: newNtId, fields: plan.fields, mod: this.clock() });
          if (plan.doomed.length) {
            this.deleteCardsAndOrphanNotes(
              plan.doomed.map((c) => c.id),
              { preserveNotes: true },
            );
          }
          for (const { card, ord } of plan.survivors) {
            if (card.ord !== ord) this.put('cards', { ...card, ord, mod: this.clock() });
          }
          this.generateMissingCards(this.notes.get(plan.note.id)!, plan.deckId);
        }
      },
      { undoable: false },
    );
    this.undoStack = [];
    return summary;
  }

  /** Creates a blank note type with Anki's Basic defaults and returns it. */
  createNotetype(name: string): Notetype {
    const nt = blankNotetype(this.newId(), name, this.clock());
    this.transact('Add note type', () => this.put('notetypes', nt));
    return nt;
  }

  saveNotetype(nt: Notetype) {
    // Field tags stay aligned with fields when a field is added in
    // the editor (new fields are untagged).
    const fieldTags = nt.fieldTags
      ? nt.fields.map((_, i) => nt.fieldTags?.[i] ?? null)
      : undefined;
    this.transact('Edit note type', () =>
      this.put('notetypes', { ...nt, ...(fieldTags ? { fieldTags } : {}), mod: this.clock() }),
    );
  }

  putNotetype(nt: Notetype) {
    this.put('notetypes', nt);
  }

  /**
   * Removes a field from a note type: the field's content is dropped from
   * every note of the type and references to it are stripped from the card
   * templates (see stripFieldReferences). Cards are kept; field removal
   * itself never deletes a card (a later note edit reconciles cloze
   * cards against the surviving fields, #217). Destructive and final
   * (no undo, and earlier undo history is cleared), like card deletion;
   * the note type and each touched note
   * journal as ordinary record changes so the removal syncs. The last
   * remaining field cannot be removed: a note type needs at least one.
   */
  removeNotetypeField(notetypeId: number, fieldIndex: number) {
    const nt = this.notetypes.get(notetypeId);
    if (!nt) throw new Error('Unknown note type');
    if (fieldIndex < 0 || fieldIndex >= nt.fields.length) throw new Error('Unknown field');
    if (nt.fields.length === 1) throw new Error('A note type needs at least one field');
    // Anki marks the first four Image Occlusion fields preventDeletion:
    // removing one breaks the mask editor and card rendering. Identity
    // follows the field tag when stored, else the stock position.
    const ioTag = nt.fieldTags ? (nt.fieldTags[fieldIndex] ?? null) : isImageOcclusionNotetype(nt) ? fieldIndex : null;
    if (isImageOcclusionNotetype(nt) && ioTag !== null && ioTag < 4) {
      throw new Error(`The ${nt.fields[fieldIndex]} field cannot be removed from an Image Occlusion note type`);
    }
    const field = nt.fields[fieldIndex];
    this.transact(
      'Remove field',
      () => {
        const now = this.clock();
        this.put('notetypes', {
          ...nt,
          fields: nt.fields.filter((_, i) => i !== fieldIndex),
          ...(nt.fieldTags ? { fieldTags: nt.fieldTags.filter((_, i) => i !== fieldIndex) } : {}),
          templates: nt.templates.map((t) => ({
            ...t,
            qfmt: stripFieldReferences(t.qfmt, field, nt.fields),
            afmt: stripFieldReferences(t.afmt, field, nt.fields),
          })),
          sortField: nt.sortField === fieldIndex ? 0 : nt.sortField > fieldIndex ? nt.sortField - 1 : nt.sortField,
          mod: now,
        });
        for (const note of this.notes.values()) {
          if (note.notetypeId !== notetypeId || fieldIndex >= note.fields.length) continue;
          this.put('notes', { ...note, fields: note.fields.filter((_, i) => i !== fieldIndex), mod: now });
        }
      },
      { undoable: false },
    );
    // Field positions shift, so earlier undo entries hold before-images
    // whose field arrays no longer align with the note type. Drop them,
    // as remote apply and import do.
    this.undoStack = [];
  }

  /**
   * Removes a card type (template) from a standard note type: every card
   * generated from that template is deleted (with its scheduling state;
   * review history rows are preserved, as for any card deletion) while the
   * notes are kept, and cards from later templates are renumbered down one
   * ordinal so they keep rendering their own template. Deletion goes
   * through deleteCardsAndOrphanNotes, so each card records a delete event
   * and the removal syncs; the note type and renumbered cards journal as
   * record changes. Destructive and final (no undo, and earlier undo
   * history is cleared). The last remaining
   * card type cannot be removed, and cloze note types have a single
   * template by construction, so they are refused too.
   */
  removeCardType(notetypeId: number, templateIndex: number) {
    const nt = this.notetypes.get(notetypeId);
    if (!nt) throw new Error('Unknown note type');
    if (nt.kind !== 'standard') throw new Error('Cloze note types have a single card type');
    if (templateIndex < 0 || templateIndex >= nt.templates.length) throw new Error('Unknown card type');
    if (nt.templates.length === 1) throw new Error('A note type needs at least one card type');
    const noteIds = new Set([...this.notes.values()].filter((n) => n.notetypeId === notetypeId).map((n) => n.id));
    const doomed = [...this.cards.values()].filter((c) => noteIds.has(c.noteId) && c.ord === templateIndex);
    const renumber = [...this.cards.values()].filter((c) => noteIds.has(c.noteId) && c.ord > templateIndex);
    this.transact(
      'Remove card type',
      () => {
        this.put('notetypes', {
          ...nt,
          templates: nt.templates.filter((_, i) => i !== templateIndex),
          mod: this.clock(),
        });
        this.deleteCardsAndOrphanNotes(
          doomed.map((c) => c.id),
          { preserveNotes: true },
        );
        for (const c of renumber) this.put('cards', { ...c, ord: c.ord - 1, mod: this.clock() });
      },
      { undoable: false },
    );
    // Cards are renumbered, so earlier undo entries hold before-images
    // whose ordinals no longer align with the templates. Drop them, as
    // remote apply and import do.
    this.undoStack = [];
  }

  /**
   * Everything deleting a note type would destroy: the live notes of
   * the type and their cards, plus the copies held only in pending
   * deck-delete snapshots (#125). A note inside a deck delete's Undo
   * window is out of the live maps but not deleted yet; scanning live
   * notes alone would miss it, undercount the confirmation, and let
   * cancelDeckDelete restore it pointing at the deleted type (#45).
   * A snapshot note that is also live counts by its live type, so a
   * note changed to another type during the window survives.
   */
  private notetypeDeletionPlan(notetypeId: number) {
    const liveNotes = [...this.notes.values()].filter((n) => n.notetypeId === notetypeId);
    const liveNoteIds = new Set(liveNotes.map((n) => n.id));
    const snapshotOnlyNotes = new Map<number, Note>();
    for (const pending of this.pendingDeckDeletes.values()) {
      for (const note of pending.notes) {
        if (note.notetypeId === notetypeId && !this.notes.has(note.id)) {
          snapshotOnlyNotes.set(note.id, note);
        }
      }
    }
    const noteIds = new Set([...liveNoteIds, ...snapshotOnlyNotes.keys()]);
    const cardsById = new Map<number, Card>();
    for (const pending of this.pendingDeckDeletes.values()) {
      for (const card of [...pending.cards, ...(pending.claimedCards ?? [])]) {
        if (noteIds.has(card.noteId)) cardsById.set(card.id, card);
      }
    }
    const liveCardIds = new Set<number>();
    for (const card of this.cards.values()) {
      if (!noteIds.has(card.noteId)) continue;
      liveCardIds.add(card.id);
      cardsById.set(card.id, card);
    }
    return {
      noteIds,
      liveNoteIds,
      snapshotOnlyNotes,
      cards: [...cardsById.values()],
      liveCardIds,
      counts: { notes: noteIds.size, cards: cardsById.size },
    };
  }

  /**
   * Note/card counts a note-type deletion would destroy, including
   * records held only in pending deck-delete snapshots, so the
   * confirmation never undercounts (#45).
   */
  notetypeDeletionCounts(notetypeId: number): { notes: number; cards: number } {
    return this.notetypeDeletionPlan(notetypeId).counts;
  }

  /**
   * Deletes the planned notes and cards with journaled cleanup: each
   * card records a manual delete event (unless one already exists, or
   * its home deck is already gone and no event can be routed for
   * replay, in which case the journaled tombstone still removes the
   * server doc) and each note/card removal journals with a deleted-uid
   * tombstone. Snapshot-only records journal through journalRemoval,
   * like deck-delete finalization, and are purged from the pending
   * snapshots so neither cancel (resurrection) nor finalize (a second
   * delete event) touches them again. Runs inside the caller's
   * transaction with journaling enabled.
   */
  private executeNotetypeNoteDeletion(plan: ReturnType<Collection['notetypeDeletionPlan']>) {
    const pendingBefore = new Map(
      [...this.pendingDeckDeletes].map(([deckId, pending]) => [deckId, CLONE(pending)]),
    );
    try {
      const now = this.clock();
      for (const card of [...plan.cards].sort((a, b) => a.uid.localeCompare(b.uid))) {
        if (!this.hasManualDeleteEvent(card.uid)) {
          const homeDeckId = card.odid ?? card.deckId;
          const deckUid = this.decks.get(homeDeckId)?.uid ?? this.pendingDeckUid(homeDeckId);
          if (deckUid) {
            const revlog = this.addRevlog({
              cardId: card.id,
              occurredAt: now,
              ease: 0,
              ivl: 0,
              lastIvl: card.ivl,
              factor: 0,
              time: 0,
              type: RevlogType.Manual,
            });
            this.recordManualEvent(CLONE(card), CLONE(card), { action: 'delete' }, now, revlog, deckUid);
          }
        }
        if (plan.liveCardIds.has(card.id)) this.remove('cards', card.id);
        else this.journalRemoval('cards', card.id, card.uid);
      }
      for (const noteId of plan.noteIds) {
        if (plan.liveNoteIds.has(noteId)) this.remove('notes', noteId);
        else this.journalRemoval('notes', noteId, plan.snapshotOnlyNotes.get(noteId)!.uid);
      }
      let purged = false;
      for (const pending of this.pendingDeckDeletes.values()) {
        const notes = pending.notes.filter((n) => !plan.noteIds.has(n.id));
        const cards = pending.cards.filter((c) => !plan.noteIds.has(c.noteId));
        const claimedCards = (pending.claimedCards ?? []).filter((c) => !plan.noteIds.has(c.noteId));
        const deletedCardIds = pending.deletedCardIds.filter(
          (id) => !plan.cards.some((c) => c.id === id),
        );
        const orphanedNoteIds = pending.orphanedNoteIds.filter((id) => !plan.noteIds.has(id));
        if (
          notes.length !== pending.notes.length ||
          cards.length !== pending.cards.length ||
          claimedCards.length !== (pending.claimedCards ?? []).length ||
          deletedCardIds.length !== pending.deletedCardIds.length ||
          orphanedNoteIds.length !== pending.orphanedNoteIds.length
        ) {
          purged = true;
        }
        pending.notes = notes;
        pending.cards = cards;
        pending.claimedCards = claimedCards;
        pending.deletedCardIds = deletedCardIds;
        pending.orphanedNoteIds = orphanedNoteIds;
      }
      if (purged) this.persistPendingDeckDeletes();
    } catch (error) {
      // The caller's transaction rolls back the live maps, but the
      // pending snapshots are plain fields it does not snapshot.
      this.pendingDeckDeletes = pendingBefore;
      this.persistPendingDeckDeletes();
      throw error;
    }
  }

  /**
   * Cascade for a note type deleted elsewhere (pulled tombstone or the
   * snapshot guard, #45): notes of the type still held locally were
   * created concurrently with the deletion, so no tombstones for them
   * exist yet. Delete them with journaled cleanup so the next push
   * removes their server docs and the deleting device converges.
   * Journaling is forced on for the cleanup even inside a remote
   * apply, the same flip applyNoteDoc uses for a merged note.
   */
  private cascadeDeleteNotetypeNotes(notetypeId: number): { notes: number; cards: number } {
    // Earlier undo entries hold before-images of the deleted type and
    // its notes and cards. Drop them, as local note-type deletion does,
    // even when the cascade has no notes to delete: undoing an edit of
    // the type would otherwise restore it and journal a re-push.
    this.undoStack = [];
    const plan = this.notetypeDeletionPlan(notetypeId);
    if (!plan.noteIds.size) return plan.counts;
    const wasApplying = this.applyingRemote;
    this.applyingRemote = false;
    try {
      this.transact('Delete note type', () => this.executeNotetypeNoteDeletion(plan), {
        undoable: false,
      });
    } finally {
      this.applyingRemote = wasApplying;
    }
    return plan.counts;
  }

  /**
   * Deletes a note type and, as in Anki, every note of the type with its
   * cards, including notes held only in a pending deck-delete snapshot
   * (#125): those are purged from the snapshot with the same journaled
   * cleanup, so cancelling the deck delete cannot resurrect them and
   * finalizing it does not delete them twice. Each card records a
   * delete event and each note/card removal journals with a deleted-uid
   * tombstone; the note type record itself is removed the same
   * journaled way, so the push writes its tombstone and a second
   * device converges (applyTombstone covers notetypes and cascades to
   * notes created concurrently with the deletion). Destructive and
   * final like field/card-type removal: not undoable, and earlier undo
   * history is cleared, because stale before-images would restore notes
   * whose type no longer exists.
   *
   * Two refusals. The last remaining note type cannot be deleted: the
   * note editor and import flows assume at least one exists. Built-in
   * types cannot be deleted either: they are seeded defaults that
   * ensureDefaults re-adds on load when missing (and the editor and
   * quick-add fall back to Basic), so a deletion would resurrect on the
   * next load and re-push instead of converging. Making built-ins
   * deletable needs seed-once defaults first. Returns the counts
   * deleted, for the confirmation/toast UI.
   */
  deleteNotetype(notetypeId: number): { notes: number; cards: number } {
    const nt = this.notetypes.get(notetypeId);
    if (!nt) throw new Error('Unknown note type');
    if (this.notetypes.size === 1) throw new Error('The last note type cannot be deleted');
    if (isBuiltinNotetype(nt)) throw new Error('Built-in note types cannot be deleted');
    const plan = this.notetypeDeletionPlan(notetypeId);
    this.transact(
      'Delete note type',
      () => {
        this.executeNotetypeNoteDeletion(plan);
        this.remove('notetypes', notetypeId);
      },
      { undoable: false },
    );
    // Earlier undo entries hold before-images of the deleted notes and
    // cards. Drop them, as field/card-type removal does.
    this.undoStack = [];
    return plan.counts;
  }

  // ---------- tags ----------

  allTags(): Map<string, number> {
    const counts = new Map<string, number>();
    const canon = new Map<string, string>();
    for (const n of this.notes.values()) {
      for (const t of n.tags) {
        const k = t.toLowerCase();
        if (!canon.has(k)) canon.set(k, t);
        const name = canon.get(k)!;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return new Map([...counts].sort((a, b) => a[0].localeCompare(b[0])));
  }

  addTags(noteIds: number[], tags: string[]) {
    this.transact('Add tags', () => {
      for (const id of noteIds) {
        const n = this.notes.get(id);
        if (n) this.put('notes', { ...n, tags: normalizeTags([...n.tags, ...tags]), mod: this.clock() });
      }
    });
  }

  removeTags(noteIds: number[], tags: string[]) {
    const drop = new Set(tags.map((t) => t.toLowerCase()));
    this.transact('Remove tags', () => {
      for (const id of noteIds) {
        const n = this.notes.get(id);
        if (n) this.put('notes', { ...n, tags: n.tags.filter((t) => !drop.has(t.toLowerCase())), mod: this.clock() });
      }
    });
  }

  /** Renames a tag and its children (`old::*`). */
  renameTag(oldName: string, newName: string) {
    const o = oldName.toLowerCase();
    const clean = newName.trim().replace(/\s+/g, '_');
    this.transact('Rename tag', () => {
      for (const n of this.notes.values()) {
        let changed = false;
        const tags = n.tags.map((t) => {
          const l = t.toLowerCase();
          if (l === o) return (changed = true), clean;
          if (l.startsWith(o + '::')) return (changed = true), clean + t.slice(oldName.length);
          return t;
        });
        if (changed) this.put('notes', { ...n, tags: normalizeTags(tags), mod: this.clock() });
      }
    });
  }

  deleteTag(name: string) {
    const o = name.toLowerCase();
    this.transact('Delete tag', () => {
      for (const n of this.notes.values()) {
        const tags = n.tags.filter((t) => {
          const l = t.toLowerCase();
          return l !== o && !l.startsWith(o + '::');
        });
        if (tags.length !== n.tags.length) this.put('notes', { ...n, tags, mod: this.clock() });
      }
    });
  }

  // ---------- search ----------

  searchEnv(): SearchEnv {
    const rollover = this.settings.rolloverHour;
    return {
      now: this.clock(),
      today: this.today,
      rolloverHour: rollover,
      decks: [...this.decks.values()],
      currentDeckId: this.settings.currentDeckId,
      note: (id) => this.notes.get(id),
      notetype: (id) => this.notetypes.get(id),
      revlog: (id) => this.revlogByCard.get(id) ?? [],
      retrievability: (c) => this.retrievability(c),
      dueDay: (c) => this.dueDay(c),
    };
  }

  search(query: string): Card[] {
    const q = query.trim();
    if (!q) return [...this.cards.values()];
    const pred = compileSearch(q, this.searchEnv());
    return [...this.cards.values()].filter(pred);
  }

  /** Notes with no cards matching a query, by note-level terms (#220).
   * Card search cannot see them; Browse lists them alongside cards so
   * an emptied cloze/occlusion note stays findable and deletable. */
  searchZeroCardNotes(query: string): Note[] {
    const empty = [...this.notes.values()].filter((n) => !this.cardsByNote.get(n.id)?.length);
    const q = query.trim();
    if (!q) return empty;
    const pred = compileNoteSearch(q, this.searchEnv());
    return empty.filter(pred);
  }

  revlogFor(cardId: number): Revlog[] {
    return this.revlogByCard.get(cardId) ?? [];
  }

  dueDay(c: Card): number | undefined {
    if (c.state === CardState.New) return undefined;
    const due = this.effectiveDue(c);
    if (c.state === CardState.Review) return due;
    return dayOf(due, this.settings.rolloverHour);
  }

  retrievability(c: Card): number | undefined {
    if (c.state === CardState.New) return undefined;
    const conf = this.configForCard(c);
    const w = normalizeWeights(conf.fsrsParams);
    // Same historical-retention rule as nextStates: the SM-2 fallback derives state with
    // historical retention (default 0.9), not desired retention.
    const mem = currentMemory(
      c,
      w,
      conf.historicalRetention ?? 0.9,
      this.revlogByCard.get(c.id) ?? [],
      { today: this.today, rolloverHour: this.settings.rolloverHour },
    );
    if (!mem) return undefined;
    const elapsed = elapsedDays(c, { today: this.today, rolloverHour: this.settings.rolloverHour });
    return retrievability(w, elapsed, mem.stability);
  }

  // ---------- filtered decks ----------

  createFiltered(name: string, spec: FilteredSpec): Deck {
    let finalName = name;
    for (let i = 2; this.deckByName(finalName); i++) finalName = `${name} ${i}`;
    const deck: Deck = { id: this.newId(), uid: newUuid(), rev: 1, v: SCHEMA_VERSION, name: finalName, configId: DEFAULT_CONFIG_ID, dyn: spec, mod: this.clock() };
    this.transact('Create filtered deck', () => {
      this.put('decks', deck);
      this.rebuildFiltered(deck.id);
    });
    return this.decks.get(deck.id)!;
  }

  rebuildFiltered(deckId: number): number {
    const deck = this.decks.get(deckId);
    if (!deck?.dyn) return 0;
    const spec = deck.dyn;
    return this.transact('Rebuild filtered deck', () => {
      this.emptyFiltered(deckId);
      const pred = spec.search.trim() ? compileSearch(spec.search, this.searchEnv()) : () => true;
      let cards = [...this.cards.values()].filter(
        (c) => !c.suspended && !c.buried && c.odid === undefined && !this.decks.get(c.deckId)?.dyn && pred(c),
      );
      cards = this.sortForFiltered(cards, spec.order).slice(0, spec.limit);
      // Store the presentation position in `due`, starting at -100000,
      // as Anki does (scheduler/filtered/card.rs); `odue` keeps the
      // original due for return-home and scheduling decisions (#179).
      cards.forEach((c, i) =>
        this.put('cards', { ...c, odid: c.deckId, odue: c.due, due: -100000 + i, deckId }),
      );
      return cards.length;
    });
  }

  private sortForFiltered(cards: Card[], order: FilteredSpec['order']): Card[] {
    const key: Record<FilteredSpec['order'], (c: Card) => number> = {
      random: () => Math.random(),
      due: (c) => (c.state === CardState.New ? 1e12 + c.due : (this.dueDay(c) ?? 0)),
      added: (c) => c.noteId,
      ivlAsc: (c) => c.ivl,
      ivlDesc: (c) => -c.ivl,
      lapses: (c) => -c.lapses,
      retrievability: (c) => this.retrievability(c) ?? 2,
    };
    const k = key[order];
    const decorated = cards.map((c) => [k(c), c] as const);
    decorated.sort((a, b) => a[0] - b[0]);
    return decorated.map((d) => d[1]);
  }

  emptyFiltered(deckId: number) {
    this.transact('Empty filtered deck', () => {
      for (const c of [...this.cards.values()]) if (c.deckId === deckId) this.put('cards', this.returnHome(c));
    });
  }

  // ---------- bulk import ----------

  /** Runs a bulk mutation without recording undo history. */
  bulk<T>(label: string, fn: (api: BulkApi) => T, opts: { lowPriority?: boolean } = {}): T {
    // One eventId, one revlog row (#150): a merged backup can carry a
    // review this collection already has under a different numeric id
    // (the other device's row), and putting it would double-count the
    // review in Stats and FSRS history.
    let revlogEventIds: Set<string> | undefined;
    const api: BulkApi = {
      putCard: (c) => this.put('cards', c),
      putNote: (n) => this.put('notes', n),
      putNotetype: (n) => this.put('notetypes', n),
      putDeck: (d) => this.put('decks', d),
      putConfig: (c) => this.put('configs', c),
      putRevlog: (r) => {
        if (r.eventId) {
          revlogEventIds ??= new Set([...this.revlog.values()].map((row) => row.eventId));
          if (revlogEventIds.has(r.eventId) && this.revlog.get(r.id)?.eventId !== r.eventId) return;
          revlogEventIds.add(r.eventId);
        }
        this.put('revlog', r);
      },
      putEvent: (e) => this.putEvent(e),
      removeCard: (id) => this.remove('cards', id),
      newId: () => this.newId(),
    };
    if (opts.lowPriority) this.journalAt = 1;
    try {
      const result = this.transact(label, () => fn(api), { undoable: false });
      this.undoStack = [];
      return result;
    } finally {
      this.journalAt = undefined;
    }
  }

  /**
   * Runs an import as one atomic unit (#272). Importers mutate the live
   * collection across many steps — decks created before the bulk write,
   * notes/cards inside it, media queued one file at a time — and only
   * flush at the end, so a save failure (the reported case: the browser
   * aborted the IndexedDB transaction) used to leave the partial deck,
   * its journal entries, and the re-queued writes behind until reload,
   * and a later flush could persist the failed import silently.
   *
   * Here the pre-import state is snapshotted, flushes and emits are held
   * for the duration (so nothing persists, syncs, or renders mid-import),
   * and the whole import commits in the single flush at the end — one
   * IndexedDB transaction across every store it touched. Any failure,
   * in the importer or in that commit, restores the snapshot exactly,
   * including unsaved work queued before the import started, which is
   * then scheduled to flush as it would have without the import.
   *
   * The snapshot copies the record maps (importers replace records
   * rather than mutating stored ones in place) and deep-clones the
   * settings and sync state, which other code mutates in place — an
   * in-flight sync run advancing its cursors during the import must
   * not leak that advance past a rollback through a shared object.
   * Concurrent edits made by hand during a long import are not
   * protected — the import screen is busy for the duration, and a
   * rollback restores the pre-import queue over theirs.
   *
   * A second import (or a backup replace) started while one is
   * running is rejected, as is an import started inside a transaction:
   * running it inside the outer unit would silently drop its own
   * atomicity — it could report success for writes the outer rollback
   * then discards, or have its partial state persisted by the outer
   * commit. No importer nests inside another, so nothing legitimate
   * is refused.
   */
  /**
   * Takes the import/replace exclusion (#272) or throws
   * ImportInProgressError. Every acquisition bumps importGeneration,
   * so a sync run already in flight notices the interruption even if
   * the import finishes before the run's next phase boundary.
   */
  private acquireImportLock(opMessage: string) {
    if (this.importDepth > 0) throw new ImportInProgressError();
    if (this.op) throw new ImportInProgressError(opMessage);
    this.importDepth++;
    this.importGenerationCount++;
  }

  /** Releases the exclusion and resumes held flushes and emits. */
  private releaseImportLock() {
    this.importDepth--;
    // Unsaved work from before a failed import (or held during a
    // replace staging that failed) still needs its flush.
    if (this.puts.size || this.dels.size || this.journalDirty) this.scheduleFlush();
    if (this.emitDeferred) {
      this.emitDeferred = false;
      this.emit();
    }
  }

  async importAtomically<T>(fn: () => Promise<T>): Promise<T> {
    this.acquireImportLock(
      'Another change is already in progress. Wait for it to finish, then try the import again.',
    );
    try {
      // Let a flush already in flight settle first, so its batch is
      // either persisted or re-queued before the snapshot is taken and
      // the rollback can never discard it. Its failure is not reported
      // here: the commit flush retries those writes, and a rollback
      // re-schedules them, when a failure notifies as usual.
      await this.flushing.catch(() => {});
      const snapshot = {
        cards: new Map(this.cards),
        notes: new Map(this.notes),
        notetypes: new Map(this.notetypes),
        decks: new Map(this.decks),
        configs: new Map(this.configs),
        revlog: new Map(this.revlog),
        events: new Map(this.events),
        settings: CLONE(this.settings),
        mediaNames: new Set(this.mediaNames),
        syncJournal: new Map(this.syncJournal),
        journalDirty: this.journalDirty,
        noteBases: new Map(this.noteBases),
        deletedUids: new Map(this.deletedUids),
        firestoreSyncState: CLONE(this.firestoreSyncState),
        syncConflicts: CLONE(this.syncConflicts),
        schedVersionBlockedCards: new Set(this.schedVersionBlockedCards),
        answeredIntents: new Map(this.answeredIntents),
        pendingDeckDeletes: new Map(this.pendingDeckDeletes),
        undoStack: [...this.undoStack],
        lastId: this.lastId,
        deviceId: this.deviceId,
        deviceSequence: this.deviceSequence,
        lamport: this.lamport,
        lastFlushError: this.lastFlushError,
        puts: new Map(
          [...this.puts].map(([store, values]) => [
            store,
            new Map([...values].map(([key, value]) => [key, CLONE(value)])),
          ]),
        ),
        dels: new Map([...this.dels].map(([store, keys]) => [store, new Set(keys)])),
      };
      try {
        const result = await fn();
        this.importCommitting = true;
        try {
          await this.flush();
        } finally {
          this.importCommitting = false;
        }
        return result;
      } catch (error) {
        this.cards = snapshot.cards;
        this.notes = snapshot.notes;
        this.notetypes = snapshot.notetypes;
        this.decks = snapshot.decks;
        this.configs = snapshot.configs;
        this.revlog = snapshot.revlog;
        this.events = snapshot.events;
        this.settings = snapshot.settings;
        this.mediaNames = snapshot.mediaNames;
        this.syncJournal = snapshot.syncJournal;
        this.journalDirty = snapshot.journalDirty;
        this.noteBases = snapshot.noteBases;
        this.deletedUids = snapshot.deletedUids;
        this.firestoreSyncState = snapshot.firestoreSyncState;
        this.syncConflicts = snapshot.syncConflicts;
        this.schedVersionBlockedCards = snapshot.schedVersionBlockedCards;
        this.answeredIntents = snapshot.answeredIntents;
        this.pendingDeckDeletes = snapshot.pendingDeckDeletes;
        this.undoStack = snapshot.undoStack;
        this.lastId = snapshot.lastId;
        this.deviceId = snapshot.deviceId;
        this.deviceSequence = snapshot.deviceSequence;
        this.lamport = snapshot.lamport;
        this.lastFlushError = snapshot.lastFlushError;
        this.puts = snapshot.puts;
        this.dels = snapshot.dels;
        this.queueGeneration++;
        this.reindex();
        throw error;
      }
    } finally {
      this.releaseImportLock();
    }
  }

  noteByGuid(guid: string): Note | undefined {
    for (const n of this.notes.values()) if (n.guid === guid) return n;
    return undefined;
  }

  async putMedia(name: string, data: Blob) {
    const p = this.persistence as unknown as { putMedia?: (n: string, d: Blob) => Promise<void> };
    this.mediaNames.add(name);
    this.queuePut('media', name, { name, data });
    void p;
  }

  /**
   * Removes a stored media file. Only for files nothing references
   * (the editor cleaning up a recording attached then discarded);
   * callers must check references first, as other notes may use the
   * same file.
   */
  deleteMedia(name: string) {
    this.mediaNames.delete(name);
    this.puts.get('media')?.delete(name);
    if (!this.dels.has('media')) this.dels.set('media', new Set());
    this.dels.get('media')!.add(name);
    this.scheduleFlush();
  }

  async getMedia(name: string): Promise<Blob | undefined> {
    const p = this.persistence as unknown as { getMedia?: (n: string) => Promise<Blob | undefined> };
    await this.flush();
    return p.getMedia?.(name);
  }

  /**
   * Runs a backup replace as one excluded unit (#272): the import lock
   * is held across staging AND the commit, and `fn` receives the
   * commit callback to call with the staged collection once staging
   * finishes. Holding the lock only at commit (the earlier shape) let
   * an import start and succeed while the replacement was still being
   * staged, and the commit then silently wiped the imported records;
   * a second replace staging at the same time raced the same way.
   * While the lock is held, imports and replaces are rejected,
   * scheduled flushes and emits are held, and sync does not start
   * (isImporting) — the live collection is about to be replaced, so
   * nothing may persist, sync, or render against it in the meantime.
   * If staging or the commit throws, the live collection is untouched
   * and the held flushes/emits resume on release.
   */
  async replaceAtomically<T>(
    fn: (commit: (source: Collection) => Promise<void>) => Promise<T>,
  ): Promise<T> {
    this.acquireImportLock(
      'Another change is already in progress. Wait for it to finish, then try again.',
    );
    let active = true;
    let committed = false;
    try {
      return await fn(async (source) => {
        if (!active) throw new Error('Replace commit called after staging finished');
        if (committed) throw new Error('Replace already committed');
        if (source === this) throw new Error('Cannot replace a collection with itself');
        committed = true;
        // Only the commit's own flushes go through; staging held them.
        this.importCommitting = true;
        try {
          await this.replaceWithLocked(source);
        } finally {
          this.importCommitting = false;
        }
      });
    } finally {
      active = false;
      this.releaseImportLock();
    }
  }

  /**
   * Atomically replaces this collection with a fully prepared collection.
   * The source must be staged and flushed before this is called. The live
   * in-memory state is reloaded only after the persistence transaction commits.
   *
   * A replace and an import exclude each other (#272): starting a
   * replace while an import runs is rejected (the import's commit or
   * rollback would land over the replaced collection), and the replace
   * holds the import lock for its duration so an import starting
   * mid-replace is rejected the same way, instead of snapshotting the
   * pre-replace state and flushing it back over the replacement.
   * Callers that stage the source first (backup restore) use
   * replaceAtomically so the exclusion spans the staging too.
   */
  async replaceWith(source: Collection) {
    if (source === this) throw new Error('Cannot replace a collection with itself');
    await this.replaceAtomically((commit) => commit(source));
  }

  private async replaceWithLocked(source: Collection) {
    await this.flush();
    await source.flush();

    const all = await source.persistence.loadAll();
    const puts = new Map<StoreName, Map<IDBValidKey, unknown>>();
    for (const store of STORES) {
      const rows = new Map<IDBValidKey, unknown>();
      for (const value of all[store] ?? []) {
        const record = value as Record<string, unknown>;
        const key = store === 'meta' ? record.key : store === 'media' ? record.name : store === 'events' ? record.eventId : record.id;
        if (typeof key !== 'string' && typeof key !== 'number') {
          throw new Error(`Staged collection contains a row without a valid ${store} key`);
        }
        rows.set(key, value);
      }
      puts.set(store, rows);
    }

    // Persist all collection metadata even when a fresh staging collection
    // has not needed to queue a particular meta row yet.
    const meta = puts.get('meta')!;
    meta.set('settings', { key: 'settings', value: source.settings });
    meta.set('syncJournal', { key: 'syncJournal', value: [...source.syncJournal] });
    meta.set('device', { key: 'device', value: { deviceId: source.deviceId } });
    meta.set('deviceSequence', { key: 'deviceSequence', value: source.deviceSequence });

    // Some persistence implementations load media lazily. The staging
    // collection used for backup restore is in-memory, but keep this method
    // correct if its source exposes media names separately.
    const mediaRows = puts.get('media')!;
    for (const name of source.mediaNames) {
      if (mediaRows.has(name)) continue;
      const blob = await source.getMedia(name);
      if (!blob) throw new Error(`Staged media "${name}" could not be read`);
      mediaRows.set(name, { name, data: blob });
    }

    await this.persistence.replaceAll(puts);
    this.undoStack = [];
    this.answeredIntents.clear();
    this.lastFlushError = null;
    await this.load();
  }

  /**
   * Drops every in-memory row, index, listener, and pending flush so a
   * signed-out account's data can never appear in another account's UI
   * (issue #33). The database is untouched; use close() to also release
   * the connection. The caller must flush first: dispose() does not save.
   */
  dispose() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    // A pending deck delete must not finalize into a disposed collection;
    // its persisted snapshot is finalized on the next load instead (#125).
    for (const timer of this.pendingDeckDeleteTimers.values()) clearTimeout(timer);
    this.pendingDeckDeleteTimers.clear();
    this.pendingDeckDeletes.clear();
    this.cards.clear();
    this.notes.clear();
    this.notetypes.clear();
    this.decks.clear();
    this.configs.clear();
    this.revlog.clear();
    this.events.clear();
    this.settings = CLONE(DEFAULT_SETTINGS);
    this.mediaNames.clear();
    this.revlogByCard.clear();
    this.cardsByNote.clear();
    this.cardsByDeck = null;
    this.loadBalancerCache = null;
    this.syncJournal.clear();
    this.answeredIntents.clear();
    this.undoStack = [];
    this.op = null;
    this.listeners.clear();
    this.flushErrorListeners.clear();
    this.schedVersionBlockedCards.clear();
    this.version = 0;
  }

  /** Disposes in-memory state and closes the persistence connection. */
  async close(): Promise<void> {
    this.dispose();
    await this.persistence.close?.();
  }

  /**
   * Erases this account's local collection only. The persistence is the
   * per-account database (issue #33), so another account's collection on
   * the same device is untouched. Sync (issue #34) has not landed yet, so
   * there is no server copy to re-download.
   */
  async wipe() {
    await this.flush();
    await this.persistence.clear();
    this.undoStack = [];
    await this.load();
  }
}

export interface BulkApi {
  putCard(c: Card): void;
  putNote(n: Note): void;
  putNotetype(n: Notetype): void;
  putDeck(d: Deck): void;
  putConfig(c: DeckConfig): void;
  putRevlog(r: Revlog): void;
  putEvent(e: ReviewEvent): void;
  removeCard(id: number): void;
  newId(): number;
}

export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags.flatMap((t) => t.split(/\s+/))) {
    const t = raw.trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

export function randomGuid(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => chars[b % chars.length]).join('');
}

/** Sorts deck names component-wise so children follow their parent. */
export function compareDeckNames(a: string, b: string): number {
  const pa = a.split('::');
  const pb = b.split('::');
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const c = pa[i].localeCompare(pb[i], undefined, { numeric: true, sensitivity: 'base' });
    if (c) return c;
  }
  return pa.length - pb.length;
}
