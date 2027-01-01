import { col } from './state';
import type { Counts, DeckNode } from '../core/collection';
import { compensatedEventIds } from '../core/replay';
import { retentionRate, trueRetention } from '../core/stats';

/** Event IDs of reviews undone by a patch compensation; those answers no longer stand. */
const compensated = (): ReadonlySet<string> => compensatedEventIds([...col.events.values()]);

// Shared deck helpers for the redesigned Decks screens (PR 2). Everything
// here is computed from real review data; nothing is sampled or hard-coded.

// Deck colours for tiles and the sidebar rows (same swatches as the
// new-deck sheet in the mockup). A deck with a stored colour keeps it;
// otherwise the colour is derived from the deck id, so a deck keeps its
// colour across renames and devices.
export const DECK_COLORS = ['#5856d6', '#0e7c86', '#d96c00', '#c9346b', '#1e8a49', '#0a6ed1'];
export const deckColor = (deck: { id: number; color?: string }) =>
  deck.color ?? DECK_COLORS[((deck.id % DECK_COLORS.length) + DECK_COLORS.length) % DECK_COLORS.length];

/** Cards due today in a counts object (new + learning + review). */
export const dueOfCounts = (c: Counts): number => c.new + c.learn + c.review;

/**
 * Total cards due today across all real decks (filtered decks excluded),
 * from one deck-tree snapshot. Roots aggregate their subdecks, so summing
 * roots counts every card once. The tab badge and the Decks summary must
 * both read this from the same snapshot (#342): the learning count is
 * time-dependent (intraday cards enter it as they come due), so two
 * snapshots taken at different moments can legitimately differ, and
 * showing both at once reads as a bug.
 */
export function totalDue(tree: DeckNode[]): number {
  let n = 0;
  for (const node of tree) {
    if (node.deck.dyn) continue;
    n += dueOfCounts(node.counts);
  }
  return n;
}

/** Finds a deck node anywhere in the deck tree (roots nest children). */
export function findDeckNode(nodes: DeckNode[], deckId: number): DeckNode | undefined {
  for (const n of nodes) {
    if (n.deck.id === deckId) return n;
    const inChild = findDeckNode(n.children, deckId);
    if (inChild) return inChild;
  }
  return undefined;
}

/** Cards reviewed today (any rating above Again counts as an answer). Same
 * definition as the old "Studied N cards today" line. An undone review no
 * longer stands, so it is excluded, matching the Stats Today panel. */
export function studiedToday(): number {
  const startOfToday = col.dayStart(col.today);
  const undone = compensated();
  let n = 0;
  for (const r of col.revlog.values()) {
    if (r.id >= startOfToday && r.ease > 0 && !undone.has(r.eventId)) n++;
  }
  return n;
}

/**
 * Daily-goal ring: the share of today's due workload already studied.
 * The goal is to clear today's due cards, so studied / (studied + due).
 * With nothing due and nothing studied the goal is already met (100%).
 */
export function goalPercent(studied: number, due: number): number {
  if (studied + due === 0) return 100;
  return Math.round((studied / (studied + due)) * 100);
}

/**
 * Desktop progress bar: the same "share of today's due already studied"
 * for one deck (including its subdecks). Empty decks have no workload to
 * measure, so they read 0 rather than a full bar.
 */
export function deckProgress(deckId: number, due: number): number {
  if (deckCardIds(deckId).size === 0) return 0;
  const studied = studiedTodayForDeck(deckId);
  if (studied + due === 0) return 100;
  return Math.round((studied / (studied + due)) * 100);
}

/** Card ids in a deck and its subdecks (filtered-deck cards count by home deck). */
function deckCardIds(deckId: number): Set<number> {
  const ids = new Set(col.deckAndChildren(deckId).map((d) => d.id));
  const out = new Set<number>();
  for (const c of col.cards.values()) {
    if (ids.has(c.odid ?? c.deckId)) out.add(c.id);
  }
  return out;
}

/** Reviews answered today in a deck and its subdecks. An undone review no
 * longer stands, so it is excluded, matching the Stats Today panel. */
export function studiedTodayForDeck(deckId: number): number {
  const ids = deckCardIds(deckId);
  const startOfToday = col.dayStart(col.today);
  const undone = compensated();
  let n = 0;
  for (const r of col.revlog.values()) {
    if (r.id >= startOfToday && r.ease > 0 && ids.has(r.cardId) && !undone.has(r.eventId)) n++;
  }
  return n;
}

/**
 * All-time true retention for a deck and its subdecks: review-type answers
 * only, pass means Hard, Good or Easy (the same definition Stats uses).
 * Undefined when the deck has no review answers yet.
 */
export function retentionForDeck(deckId: number): number | undefined {
  const ids = deckCardIds(deckId);
  const log = [...col.revlog.values()].filter((r) => ids.has(r.cardId));
  const rows = trueRetention(log, col.today, col.settings.rolloverHour, compensated());
  const all = rows[rows.length - 1];
  const rate = retentionRate(all.youngPass + all.maturePass, all.youngFail + all.matureFail);
  return rate === undefined ? undefined : Math.round(rate * 100);
}
