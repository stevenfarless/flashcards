/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { col } from '../src/ui/state';
import { DeckList } from '../src/ui/DeckList';
import { DeckDetail } from '../src/ui/DeckDetail';
import { App } from '../src/ui/App';
import { initSession } from '../src/ui/session';
import { CardState } from '../src/core/types';
import { deckProgress, goalPercent, retentionForDeck, studiedToday, totalDue } from '../src/ui/deckUtil';

// Redesign PR 2 (Decks + deck detail + deck menu): spec sections 2, 4, 9,
// 10 and the audit mapping in 12 for #112, #113, #114, #116 (Decks parts).
// Source-level pins plus live render tests against the session collection.
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const css = read('src/styles.css');
const app = read('src/ui/App.tsx');
const decks = read('src/ui/DeckList.tsx');
const detail = read('src/ui/DeckDetail.tsx');
const util = read('src/ui/deckUtil.ts');

// Preact schedules effects on requestAnimationFrame; a plain microtask tick
// is not enough for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

// jsdom does not provide matchMedia; App calls it in an effect (real
// browsers always have it). Same stub as redesign-pr4.test.ts.
if (typeof window.matchMedia !== 'function') {
  (window as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const T0 = new Date(2026, 9, 29, 12, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

let root: HTMLElement;
let now = T0;

beforeEach(async () => {
  await col.wipe();
  now = T0;
  col.clock = () => now;
  location.hash = '#/';
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  // Imperative dialogs (confirm/prompt) mount into document.body.
  document.body.querySelectorAll('.backdrop').forEach((el) => el.remove());
});

function seedDeck(name: string, n: number) {
  const deck = col.getOrCreateDeck(name);
  for (let i = 0; i < n; i++) col.addNote(NT_BASIC, [`q${i}`, `a${i}`], [], deck.id);
  return deck;
}

function rowNamed(name: string) {
  return [...root.querySelectorAll('.deck-row')].find((r) => r.querySelector('.deck-name')?.textContent === name);
}

describe('Decks screen structure', () => {
  it('has the date line, large title, summary, ring and Study now', () => {
    expect(decks).toContain('date-line');
    expect(decks).toContain('<h2>Decks</h2>');
    expect(decks).toContain('class="summary"');
    expect(decks).toContain('due-num');
    expect(decks).toContain('cards due today');
    expect(decks).toContain('ring-wrap');
    expect(decks).toContain('Daily goal,');
    expect(decks).toContain('Study now');
    expect(decks).toContain('All caught up');
    expect(decks).toContain('Your decks');
    expect(decks).toContain('New deck');
  });

  it('drops the old Decks chrome: today line, add menu, deck menu, bare counts', () => {
    expect(decks).not.toContain('today-line');
    expect(decks).not.toContain('Tap a deck to study');
    expect(decks).not.toContain('addMenu');
    expect(decks).not.toContain('deckMenu');
    expect(decks).not.toContain('CountsView');
    expect(decks).not.toContain('class="counts"');
    expect(decks).not.toContain('Rebuild');
    expect(decks).not.toContain('Custom Study');
    expect(decks).not.toContain('Add subdeck');
    expect(decks).not.toContain('Unbury');
    expect(decks).not.toContain('aria-label="Add deck"');
    expect(decks).not.toContain('aria-label="Import"');
  });

  it('keeps the storage note once, in flow below the list', () => {
    expect(decks).toContain('class="storage-note"');
    expect(decks).toContain("Your cards are stored on this device. Back up from Settings so a cleared browser can't take them.");
  });

  it('labels every count with a coloured dot (#112)', () => {
    expect(decks).toContain('dot-count');
    // DeckList builds the class from the kind (`dot-${kind}`); the detail
    // trio spells the three classes out.
    expect(detail).toContain('dot-new');
    expect(detail).toContain('dot-learn');
    expect(detail).toContain('dot-review');
    expect(css).toContain('.dot-new { background: var(--blue); }');
    expect(css).toContain('.dot-learn { background: var(--orange); }');
    expect(css).toContain('.dot-review { background: var(--green); }');
  });
});

describe('Decks screen CSS', () => {
  it('styles the summary, ring, rows and pills to the mockup', () => {
    expect(css).toContain('.content.decks { padding: 2px 20px calc(104px + var(--safe-bottom)); }');
    expect(css).toContain('.large-head .date-line { font-size: 13px;');
    expect(css).toContain('.large-head h2 { font-size: 31px;');
    expect(css).toContain('.summary { background: var(--accent-tint); border-radius: 28px;');
    expect(css).toContain('.summary .due-num { font-size: 42px;');
    expect(css).toContain('.ring-wrap { margin-left: auto; position: relative; width: 78px; height: 78px;');
    // The dasharray lives on the SVG circle in DeckList, not in CSS.
    expect(decks).toContain('stroke-dasharray="226.2"');
    expect(css).toContain('.primary-btn {');
    expect(css).toContain('min-height: 54px; border-radius: 17px; background: var(--accent-bright);');
    expect(css).toContain('.deck-row {');
    expect(css).toContain('.deck-row:focus-visible');
    expect(css).toContain('.deck-tile {');
    expect(css).toContain('width: 44px; height: 44px; border-radius: 14px;');
    expect(css).toContain('.due-pill {');
    expect(css).toContain('.section-head h3 { font-size: 20px;');
  });

  it('turns the list into a desktop grid with vertical cards and a progress bar', () => {
    expect(css).toContain('.deck-list { grid-template-columns: repeat(auto-fill, minmax(252px, 1fr));');
    expect(css).toContain('.deck-row {');
    expect(css).toContain('flex-direction: column; align-items: stretch;');
    expect(css).toContain('border-radius: 24px; box-shadow: var(--shadow-card); padding: 20px;');
    expect(css).toContain('transform: translateY(-3px);');
    expect(css).toContain('.deck-progress { display: block; height: 6px;');
    expect(css).toContain('.deck-study {');
    expect(css).toContain('min-height: 44px; border-radius: 13px; background: var(--accent-tint);');
    expect(css).toContain('.deck-row .due-pill, .deck-row .twisty { display: none; }');
    expect(css).toContain('.summary { grid-template-columns: 1fr auto;');
    expect(css).toContain('.large-head { display: none; }');
    expect(css).toContain('.detail-wrap { max-width: 760px; margin: 0 auto; }');
  });

  it('gives deck names two lines and the reclaimed row width before ellipsizing (#283)', () => {
    // At 390px the tile, due pill and chevron left a one-line name so
    // little width that even short names ellipsized and sibling decks
    // differing only past the cut looked identical. The name now wraps
    // to two lines, and the row chrome gives width back: tighter gaps
    // and right padding, a smaller pill, and no trailing chevron.
    const name = css.match(/^\.deck-name \{[^}]*\}/m)?.[0] ?? '';
    expect(name).toContain('-webkit-line-clamp: 2');
    expect(name).toContain('line-clamp: 2');
    expect(name).not.toContain('white-space: nowrap');
    expect(css).toContain('.deck-meta { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); }');
    const row = css.match(/^\.deck-row \{[^}]*\}/m)?.[0] ?? '';
    expect(row).toContain('gap: 10px');
    expect(row).toContain('padding: 12px 12px 12px 16px');
    expect(css).toContain('border-radius: 999px; padding: 4px 8px;');
    expect(decks).not.toContain('class="chev"');
    expect(css).not.toContain('.deck-row .chev');
    // The separator still starts at the name: 16 padding + 44 tile + 10
    // gap, plus 28 twisty + 10 gap on a parent row.
    expect(decks).toContain('const sep = 70 + depth * 18 + (hasKids ? 38 : 0);');
    // Desktop cards keep the full, unclamped name they had before.
    expect(css).toContain(
      '.deck-row .deck-name { font-size: 18.5px; display: block; -webkit-line-clamp: none; line-clamp: none; overflow: visible; }',
    );
  });

  it('pushes the detail screen in from the right', () => {
    expect(css).toContain('.screen.push-in { animation: push-in .3s');
    expect(css).toContain('@keyframes push-in');
    expect(css).toContain('translateX(32px)');
  });

  it('push-in carries no fill mode, so the sheet is not trapped under the tab bar', () => {
    // The fill-both animation left a computed transform on .screen,
    // making it a stacking context: the fixed backdrop was trapped
    // inside it and the phone tab bar painted over the sheet's Cancel
    // button at 390px. With no fill mode the animation ends at the
    // natural state and the sheet paints above the tab bar.
    const rule = css.match(/\.screen\.push-in \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('animation: push-in');
    expect(rule).not.toContain('both');
    expect(rule).not.toContain('forwards');
    expect(rule).not.toContain('backwards');
  });

  it('push-in cannot widen the document or scroll sideways (#265)', () => {
    // The settled detail layout fits a phone, but the push-in
    // translateX(32px) expanded the scrollable overflow area for the
    // length of the animation: at a 512px viewport the document
    // measured wider than the viewport, the right edge (Review stat, deck-options
    // button, Add card, Up next pill) sat off-screen, and a horizontal
    // scrollbar showed. Clipping x-overflow at the app shell keeps the
    // transition inside the viewport; clip (not hidden) creates no
    // scroll container, so the sticky navbar/sidebar still work.
    const app = css.match(/\.app \{[^}]*\}/)?.[0] ?? '';
    expect(app).toContain('overflow-x: clip');
    expect(app).not.toContain('overflow-x: hidden');
    // The detail rows named in #265 also size their tracks from zero,
    // so a label's min-content can never force the column wider than
    // the screen at narrow widths or large text sizes.
    expect(css).toContain('.stat-trio { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));');
    expect(css).toContain('.detail-actions { display: grid; grid-template-columns: minmax(0, 1fr);');
    expect(css).toContain('.detail-row-actions { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);');
    expect(css).toContain('.up-next-row .texts { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr);');
  });
});

describe('Decks screen (rendered)', () => {
  it('shows the summary totals, labelled breakdown and goal ring', async () => {
    seedDeck('Spanish', 3);
    seedDeck('French', 2);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.due-num')?.textContent).toBe('5');
    expect(root.querySelector('.due-label')?.textContent).toBe('cards due today');
    const brk = root.querySelector('.due-break')?.textContent ?? '';
    expect(brk).toContain('5 new');
    expect(brk).toContain('0 learning');
    expect(brk).toContain('0 review');
    expect(root.querySelector('.ring-wrap')?.getAttribute('aria-label')).toBe('Daily goal, 0 percent complete');
    expect(root.querySelector('.ring-center b')?.textContent).toBe('0%');
    // The date line is the live date (spec: "Thursday, December 10"), not
    // the collection clock.
    expect(root.querySelector('.date-line')?.textContent).toBe(
      new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
    );
  });

  it('lists decks with labelled counts and due pills', async () => {
    seedDeck('Spanish', 3);
    seedDeck('French', 2);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    const spanish = rowNamed('Spanish')!;
    expect(spanish.querySelector('.deck-sub')?.textContent).toContain('3 new');
    expect(spanish.querySelector('.due-pill')?.textContent).toBe('3 due');
    const french = rowNamed('French')!;
    expect(french.querySelector('.deck-sub')?.textContent).toContain('2 new');
    expect(french.querySelector('.due-pill')?.textContent).toBe('2 due');
  });

  it('keeps long sibling deck names whole in the row and its label (#283)', async () => {
    seedDeck('Anatomy: upper limb and thorax', 1);
    seedDeck('Anatomy: upper limb and abdomen', 1);
    seedDeck('Step 1 style (renal, IBD, thyroid)', 1);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    for (const name of ['Anatomy: upper limb and thorax', 'Anatomy: upper limb and abdomen', 'Step 1 style (renal, IBD, thyroid)']) {
      const row = rowNamed(name)!;
      expect(row).toBeDefined();
      expect(row.getAttribute('aria-label')).toBe(`${name}, 1 due`);
      expect(row.querySelector('.due-pill')?.textContent).toBe('1 due');
    }
  });

  it('lists an empty deck with "No cards yet" and an "Add cards" pill (#114)', async () => {
    seedDeck('Spanish', 1);
    col.getOrCreateDeck('Empty');
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    const empty = rowNamed('Empty')!;
    expect(empty.querySelector('.deck-sub')?.textContent).toBe('No cards yet');
    expect(empty.querySelector('.due-pill')?.textContent).toBe('Add cards');
  });

  it('shows a new deck immediately at 0 cards', async () => {
    seedDeck('Spanish', 1);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(rowNamed('German')).toBeUndefined();
    col.getOrCreateDeck('German');
    await tick();
    const german = rowNamed('German')!;
    expect(german.querySelector('.deck-sub')?.textContent).toBe('No cards yet');
    expect(german.querySelector('.due-pill')?.textContent).toBe('Add cards');
  });

  it('keeps Import / Add a note reachable when there are no cards at all', async () => {
    // After first-run onboarding is dismissed (#315), the plain empty
    // state is what an empty collection shows.
    col.saveSettings({ onboardingDismissed: true });
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.due-num')?.textContent).toBe('0');
    expect(rowNamed('Default')?.querySelector('.deck-sub')?.textContent).toBe('No cards yet');
    const labels = [...root.querySelectorAll('.no-cards button')].map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Import', 'Add a note']);
    expect(root.querySelector('.no-cards a')?.textContent).toContain('Get a free Spanish starter deck');
  });

  it('counts nested-deck cards once in the summary total', async () => {
    const child = col.getOrCreateDeck('Lang::Words');
    for (let i = 0; i < 3; i++) col.addNote(NT_BASIC, [`q${i}`, `a${i}`], [], child.id);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.due-num')?.textContent).toBe('3');
  });

  it('subdeck rows share the parent daily limit instead of each claiming it (#282)', async () => {
    const subs = ['A', 'B', 'C', 'D'].map((n) => seedDeck(`Hebrew::${n}`, 30));
    const parent = col.deckByName('Hebrew')!;
    col.saveConfig({ ...col.configFor(parent.id), newPerDay: 20 });
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.due-num')?.textContent).toBe('20');
    expect(rowNamed('Hebrew')?.querySelector('.due-pill')?.textContent).toBe('20 due');
    // Shares of the root-capped queue add up to the parent, in gather
    // order; no subdeck repeats the full 20 the parent already claims.
    const pills = subs.map((_, i) => rowNamed('ABCD'[i])?.querySelector('.due-pill')?.textContent);
    expect(pills).toEqual(['20 due', '0 due', '0 due', '0 due']);
    expect(rowNamed('B')?.querySelector('.deck-sub')?.textContent).toBe("Beyond today's limit");
    // Studying a subdeck on its own still yields its own limit, as in
    // Anki by default: its Study button stays enabled where the share
    // is zero, without repeating the full-limit count, and the detail
    // screen shows the study-alone counts.
    const studyBtn = rowNamed('B')?.querySelector('.deck-study') as HTMLButtonElement;
    expect(studyBtn.textContent).toContain('Study');
    expect(studyBtn.textContent).not.toContain('20');
    expect(studyBtn.disabled).toBe(false);
    const node = col.deckTree().find((n) => n.deck.id === parent.id)!;
    expect(node.counts).toEqual({ new: 20, learn: 0, review: 0 });
    expect(node.children.map((c) => c.counts.new)).toEqual([20, 0, 0, 0]);
    expect(node.children.map((c) => c.studyCounts.new)).toEqual([20, 20, 20, 20]);
    render(h(DeckDetail, { deckId: subs[1].id }), root);
    await tick();
    expect(root.querySelector('.stat-box b')?.textContent).toBe('20');
    const detailStudy = root.querySelector('.detail-actions .primary-btn') as HTMLButtonElement;
    expect(detailStudy.disabled).toBe(false);
  });

  it('opens the deck detail when a row is tapped', async () => {
    const deck = seedDeck('Spanish', 2);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    (rowNamed('Spanish') as HTMLElement).click();
    expect(location.hash).toBe(`#/deck/${deck.id}`);
  });

  it('Study now picks the deck with the most due', async () => {
    const spanish = seedDeck('Spanish', 3);
    seedDeck('French', 2);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    (root.querySelector('.summary .primary-btn') as HTMLButtonElement).click();
    expect(location.hash).toBe(`#/study/${spanish.id}`);
  });

  it('Study now is "All caught up" and disabled with nothing due', async () => {
    col.saveSettings({ onboardingDismissed: true });
    seedDeck('Spanish', 0);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    const btn = root.querySelector('.summary .primary-btn') as HTMLButtonElement;
    expect(btn.textContent).toContain('All caught up');
    expect(btn.disabled).toBe(true);
  });
});

describe('goal ring and deck progress (real data)', () => {
  it('goalPercent is the share of today’s due already studied', () => {
    expect(goalPercent(0, 0)).toBe(100);
    expect(goalPercent(0, 5)).toBe(0);
    expect(goalPercent(5, 5)).toBe(50);
    expect(goalPercent(5, 0)).toBe(100);
    expect(goalPercent(1, 3)).toBe(25);
  });

  it('counts studied-today from the revlog', async () => {
    const deck = seedDeck('Spanish', 3);
    expect(studiedToday()).toBe(0);
    const s = col.startSession(deck.id);
    const n = col.nextCard(s);
    if (n.kind !== 'card') throw new Error('expected a card');
    await col.answer(n.card.id, 3, 1000, s);
    expect(studiedToday()).toBe(1);
  });

  it('an undone review no longer counts as studied today', async () => {
    const deck = seedDeck('Spanish', 3);
    const s = col.startSession(deck.id);
    const n = col.nextCard(s);
    if (n.kind !== 'card') throw new Error('expected a card');
    await col.answer(n.card.id, 3, 1000, s);
    expect(studiedToday()).toBe(1);
    expect(deckProgress(deck.id, 2)).toBe(33);
    col.undo();
    // The answer no longer stands, so the Decks screen agrees with the
    // Stats Today panel and the deck counters.
    expect(studiedToday()).toBe(0);
    expect(deckProgress(deck.id, 3)).toBe(0);
  });

  it('deckProgress is the deck’s share of today’s due already studied', async () => {
    const deck = seedDeck('Spanish', 3);
    expect(deckProgress(deck.id, 3)).toBe(0);
    const s = col.startSession(deck.id);
    const n = col.nextCard(s);
    if (n.kind !== 'card') throw new Error('expected a card');
    await col.answer(n.card.id, 3, 1000, s);
    // One studied, two still due: 1 / 3.
    expect(deckProgress(deck.id, 2)).toBe(33);
  });

  it('an empty deck reads 0 progress, not a full bar', async () => {
    const deck = col.getOrCreateDeck('Empty');
    expect(deckProgress(deck.id, 0)).toBe(0);
  });
});

describe('upNext (collection)', () => {
  async function make() {
    const c = new Collection(new MemoryPersistence());
    let t = T0;
    c.clock = () => t;
    await c.load();
    const deck = c.getOrCreateDeck('Spanish');
    for (let i = 0; i < 4; i++) c.addNote(NT_BASIC, [`q${i}`, `a${i}`], [], deck.id);
    return { c, deck, advance: (ms: number) => (t += ms) };
  }

  it('serves due learning first, then new cards, in study order', async () => {
    const { c, deck, advance } = await make();
    const s = c.startSession(deck.id);
    const first = c.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected a card');
    await c.answer(first.card.id, 1, 1000, s); // Again -> learning, due in 1m
    // The 1m step has to elapse before the card is due again; before that
    // it is learn-ahead and correctly sorts behind the new cards.
    advance(2 * 60 * 1000);
    const up = c.upNext(deck.id, 4);
    expect(up).toHaveLength(4);
    expect(up.map((u) => u.queue)).toEqual(['learn', 'new', 'new', 'new']);
    expect(up[0].card.id).toBe(first.card.id);
    // The first preview card is the card the session would serve next.
    const s2 = c.startSession(deck.id);
    const next = c.nextCard(s2);
    if (next.kind !== 'card') throw new Error('expected a card');
    expect(next.card.id).toBe(up[0].card.id);
  });

  it('returns an empty list for an empty deck', async () => {
    const { c } = await make();
    const empty = c.getOrCreateDeck('Empty');
    expect(c.upNext(empty.id, 4)).toEqual([]);
  });
});

describe('deck retention (real data)', () => {
  // New cards take two Good answers to graduate (1m then 10m steps).
  async function graduate(cardId: number) {
    await col.answer(cardId, 3, 1000);
    now += 11 * 60 * 1000;
    await col.answer(cardId, 3, 1000);
  }

  it('is the all-time pass rate over review answers, undefined with none', async () => {
    const deck = seedDeck('Spanish', 2);
    expect(retentionForDeck(deck.id)).toBeUndefined();
    const ids = [...col.cards.values()].filter((c) => c.deckId === deck.id).map((c) => c.id);
    await graduate(ids[0]);
    await graduate(ids[1]);
    now += 2 * DAY;
    // Both cards are Review-due now: one Good (pass), one Again (fail).
    await col.answer(ids[0], 3, 1000);
    await col.answer(ids[1], 1, 1000);
    expect(retentionForDeck(deck.id)).toBe(50);
  });
});

describe('deck detail (rendered)', () => {
  it('shows the hero, stat trio, actions and the first 4 up-next cards', async () => {
    const deck = seedDeck('Spanish', 5);
    const s = col.startSession(deck.id);
    const first = col.nextCard(s);
    if (first.kind !== 'card') throw new Error('expected a card');
    await col.answer(first.card.id, 1, 1000, s); // Again -> learning, due in 1m
    now += 2 * 60 * 1000; // let the 1m step elapse so the card is due first
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    expect(root.querySelector('.detail-hero h2')?.textContent).toBe('Spanish');
    expect(root.querySelector('.detail-hero p')?.textContent).toBe('5 cards');
    const trio = [...root.querySelectorAll('.stat-box')].map((b) => b.textContent);
    expect(trio[0]).toContain('4');
    expect(trio[0]).toContain('New');
    expect(trio[1]).toContain('1');
    expect(trio[1]).toContain('Learning');
    expect(trio[2]).toContain('0');
    expect(trio[2]).toContain('Review');
    const study = root.querySelector('.study-row-flex .primary-btn') as HTMLButtonElement;
    expect(study.textContent).toContain('Study now');
    expect(study.disabled).toBe(false);
    expect(root.querySelector('.menu-btn')?.getAttribute('aria-label')).toBe('Deck options');
    const secondary = [...root.querySelectorAll('.detail-row-actions .secondary-btn')].map((b) => b.textContent?.trim());
    expect(secondary).toEqual(['Browse cards', 'Add card']);
    const rows = root.querySelectorAll('.up-next-row');
    expect(rows.length).toBe(4);
    expect(rows[0].querySelector('.front')?.textContent).toBe('q0');
    expect(rows[0].querySelector('.status-pill')?.textContent).toBe('Learning');
    expect(root.querySelector('.detail-hero h2')).not.toBeNull();
  });

  it('shows "All caught up" and the empty state for an empty deck', async () => {
    const deck = col.getOrCreateDeck('Empty');
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    expect(root.querySelector('.detail-hero p')?.textContent).toBe('No cards yet. Add your first one.');
    const study = root.querySelector('.study-row-flex .primary-btn') as HTMLButtonElement;
    expect(study.textContent).toContain('All caught up');
    expect(study.disabled).toBe(true);
    expect(root.querySelector('.up-next-empty h4')?.textContent).toBe('Nothing here yet');
    expect(root.querySelectorAll('.up-next-row').length).toBe(0);
  });

  it('shows retention once the deck has review answers', async () => {
    const deck = seedDeck('Spanish', 1);
    const cardId = [...col.cards.values()].find((c) => c.deckId === deck.id)!.id;
    await col.answer(cardId, 3, 1000);
    now += 11 * 60 * 1000;
    await col.answer(cardId, 3, 1000);
    now += 2 * DAY;
    await col.answer(cardId, 3, 1000);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    expect(root.querySelector('.detail-hero p')?.textContent).toBe('1 card · 100% retention');
  });

  it('goes back to Decks and has no nav-add of its own', async () => {
    const deck = seedDeck('Spanish', 1);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    expect(root.querySelector('.nav-add')).toBeNull();
    expect(root.querySelector('.navbar .left')?.textContent).toContain('Decks');
  });
});

describe('deck menu sheet', () => {
  it('has exactly five actions, one export, delete separated in red (#113)', () => {
    const rows = detail.match(/class="action-row/g) ?? [];
    expect(rows.length).toBe(5);
    for (const label of ['Study', 'Browse cards', 'Rename', 'Export deck', 'Delete deck']) {
      expect(detail).toContain(label);
    }
    // One export action (the header comment mentions it too, so match the
    // button itself).
    expect((detail.match(/Export deck\s*\n\s*<\/button>/g) ?? []).length).toBe(1);
    expect(detail).toContain('class="action-row danger"');
    expect(detail).toContain('Delete deck');
    expect(detail).toContain('sheet-title-block');
    expect(detail).toContain('Cancel');
  });

  it('opens from the detail menu button with all five actions', async () => {
    const deck = seedDeck('Spanish', 2);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    (root.querySelector('.menu-btn') as HTMLButtonElement).click();
    await tick();
    const sheet = document.querySelector('.sheet.deck-sheet') as HTMLElement;
    expect(sheet).not.toBeNull();
    expect(sheet.querySelector('.sheet-title-block h3')?.textContent).toBe('Spanish');
    expect(sheet.querySelector('.sheet-title-block p')?.textContent).toBe('2 cards · 2 due today');
    const labels = [...sheet.querySelectorAll('.action-row')].map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Study', 'Browse cards', 'Rename', 'Export deck', 'Delete deck']);
    expect(sheet.querySelector('.action-row.danger')?.textContent?.trim()).toBe('Delete deck');
  });

  it('Study navigates into the session', async () => {
    const deck = seedDeck('Spanish', 2);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    (root.querySelector('.menu-btn') as HTMLButtonElement).click();
    await tick();
    const study = [...document.querySelectorAll('.sheet.deck-sheet .action-row')].find(
      (b) => b.textContent?.trim() === 'Study',
    ) as HTMLButtonElement;
    study.click();
    expect(location.hash).toBe(`#/study/${deck.id}`);
  });

  it('Delete asks for confirmation, then removes the deck', async () => {
    const deck = seedDeck('Spanish', 2);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    (root.querySelector('.menu-btn') as HTMLButtonElement).click();
    await tick();
    const del = document.querySelector('.sheet.deck-sheet .action-row.danger') as HTMLButtonElement;
    del.click();
    await tick();
    // The confirm dialog names the deck and the card count.
    const dialog = document.querySelector('.sheet h2') as HTMLElement;
    expect(dialog.textContent).toContain('Delete');
    expect(document.querySelector('.dialog-body p')?.textContent).toContain('2 cards');
    const confirmBtn = [...document.querySelectorAll('.dialog-actions .btn')].find(
      (b) => b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    confirmBtn.click();
    await tick();
    expect(col.decks.has(deck.id)).toBe(false);
    expect(col.cards.size).toBe(0);
  });

  it('exports as [deck]-deck.json in the backup format', () => {
    expect(detail).toContain('makeBackup(col, { deckIds: ids })');
    expect(detail).toContain('`${safeName}-deck.json`');
  });
});

describe('filtered deck detail (rendered)', () => {
  function seedFiltered() {
    col.saveSettings({ simpleMode: false });
    const deck = seedDeck('Spanish', 3);
    const f = col.createFiltered('Cram', { search: '', limit: 10, order: 'added', reschedule: true });
    return { deck, f };
  }

  function filteredButtons() {
    return [...root.querySelectorAll('.filtered-actions .secondary-btn')].map((b) => b.textContent?.trim());
  }

  it('shows Edit and Empty on a filtered deck, hidden in Simple mode', async () => {
    const { f } = seedFiltered();
    render(h(DeckDetail, { deckId: f.id }), root);
    await tick();
    expect(filteredButtons()).toEqual(['Edit filtered deck', 'Empty']);
    // The old menu hid both actions in Simple mode; the detail row does too.
    col.saveSettings({ simpleMode: true });
    await tick();
    expect(root.querySelector('.filtered-actions')).toBeNull();
  });

  it('shows no Edit or Empty controls on a regular deck', async () => {
    const deck = seedDeck('Spanish', 2);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    expect(root.querySelector('.filtered-actions')).toBeNull();
  });

  it('Empty returns the cards to their home deck', async () => {
    const { deck, f } = seedFiltered();
    expect([...col.cards.values()].filter((c) => c.deckId === f.id)).toHaveLength(3);
    render(h(DeckDetail, { deckId: f.id }), root);
    await tick();
    const empty = [...root.querySelectorAll('.filtered-actions .secondary-btn')].find(
      (b) => b.textContent?.trim() === 'Empty',
    ) as HTMLButtonElement;
    empty.click();
    await tick();
    expect([...col.cards.values()].filter((c) => c.deckId === f.id)).toHaveLength(0);
    expect([...col.cards.values()].filter((c) => c.deckId === deck.id)).toHaveLength(3);
  });

  it('Edit opens the filtered-deck editor', async () => {
    const { f } = seedFiltered();
    render(h(DeckDetail, { deckId: f.id }), root);
    await tick();
    const edit = [...root.querySelectorAll('.filtered-actions .secondary-btn')].find(
      (b) => b.textContent?.trim() === 'Edit filtered deck',
    ) as HTMLButtonElement;
    edit.click();
    expect(location.hash).toBe(`#/filtered/${f.id}`);
  });
});

describe('App wiring for the Decks slice', () => {
  it('routes deck/:id to the detail screen and keeps Decks active there', () => {
    expect(app).toContain("case 'deck':");
    expect(app).toContain('DeckDetail');
    expect(app).toContain("head === 'deck' && t.path === ''");
    expect(app).toContain('navigate(`deck/${n.deck.id}`)');
  });

  it('counts nested-deck cards once in the tab badge total', () => {
    // A parent's counts already include its children, so summing every deck
    // double-counted nested decks (verified: 6 for 3 cards before the fix).
    // The badge total is totalDue over the shared tree snapshot (#342).
    expect(util).toContain('export function totalDue(tree: DeckNode[])');
    expect(app).toContain('const due = totalDue(tree)');
    expect(app).toContain('<DeckList tree={tree} />');
    const start = util.indexOf('export function totalDue');
    const end = util.indexOf('\n}\n', start);
    expect(util.slice(start, end)).not.toContain('sortedDecks');
  });

  it('badge and summary move together as learning cards come due (#342)', async () => {
    // 1 new card plus 2 intraday learning cards due in 10 minutes.
    // With learn-ahead off they are not counted yet; once due, both
    // surfaces must show 3. Before the fix each surface snapshotted
    // counts at its own moment (and nothing refreshed on the clock
    // alone), so the badge could read 28 while the summary read 30.
    // App gates on the session; open the local collection first, then
    // seed into it (init replaces the placeholder collection).
    await initSession();
    await col.wipe();
    col.clock = () => now;
    seedDeck('Spanish', 3);
    const cards = [...col.cards.values()];
    col.bulk('setup', (api) => {
      for (const c of cards.slice(1)) {
        api.putCard({ ...c, state: CardState.Learning, step: 0, due: now + 10 * 60_000 });
      }
    });
    expect(totalDue(col.deckTree())).toBe(1);
    render(h(App, {}), root);
    await tick();
    expect(root.querySelector('.tab-badge')?.textContent).toBe('1');
    expect(root.querySelector('.due-num')?.textContent).toBe('1');
    // Time passes with no collection change. A DeckList-only
    // re-render (here its own New deck sheet state; in the reported
    // clip, a sync-status change) must not move the summary away
    // from the badge: both read App's snapshot, so both still read 1
    // even though a fresh count would already be 3.
    now += 11 * 60_000;
    const newDeck = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('New deck'));
    newDeck!.click();
    await tick();
    expect(root.querySelector('.tab-badge')?.textContent).toBe('1');
    expect(root.querySelector('.due-num')?.textContent).toBe('1');
    // Returning to the foreground refreshes the shared snapshot, and
    // both surfaces move to 3 together.
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
    expect(root.querySelector('.tab-badge')?.textContent).toBe('3');
    expect(root.querySelector('.due-num')?.textContent).toBe('3');
    const brk = root.querySelector('.due-break')?.textContent ?? '';
    expect(brk).toContain('1 new');
    expect(brk).toContain('2 learning');
  });

  it('shares one deck-colour definition with the tiles', () => {
    expect(app).toContain("from './deckUtil'");
    expect(util).toContain('export const DECK_COLORS');
    expect(util).toContain('export const deckColor');
  });
});
