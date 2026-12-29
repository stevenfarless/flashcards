/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { Collection, DEFAULT_CONFIG_ID, DEFAULT_SETTINGS } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC, NT_IMAGE_OCCLUSION } from '../src/core/notetypes';
import { col } from '../src/ui/state';
import { Browse, resetBrowseSessionSearch } from '../src/ui/Browse';
import { Stats } from '../src/ui/Stats';
import { SettingsScreen, ShortcutsHelp } from '../src/ui/Settings';
import { CardSheet, DeckPromptSheet } from '../src/ui/sheets';
import { deckColor } from '../src/ui/deckUtil';
import { checkForUpdate, updateStatusText, type ServiceWorkerLike } from '../src/ui/swUpdate';

// Redesign PR 4 (Browse + Stats + Settings + sheets): spec sections 6-12
// and the audit mapping for #110, #115, #116. Source-level pins plus live
// render tests against the session collection.
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const css = read('src/styles.css');
const app = read('src/ui/App.tsx');
const browse = read('src/ui/Browse.tsx');
const stats = read('src/ui/Stats.tsx');
const settings = read('src/ui/Settings.tsx');
const sheets = read('src/ui/sheets.tsx');
const state = read('src/ui/state.ts');
const collection = read('src/core/collection.ts');

// Preact schedules effects on requestAnimationFrame; a plain microtask tick
// is not enough for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

// jsdom 31 does not provide matchMedia; the app calls it from applyTheme
// whenever a Settings change is saved. Stub it so Settings interactions
// do not throw an unhandled error in this environment (real browsers
// always have matchMedia).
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

let root: HTMLElement;
let now = T0;

beforeEach(async () => {
  await col.wipe();
  now = T0;
  col.clock = () => now;
  location.hash = '#/';
  localStorage.clear();
  resetBrowseSessionSearch();
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  document.body.querySelectorAll('.backdrop').forEach((el) => el.remove());
});

function seedDeck(name: string, fronts: string[]) {
  const deck = col.getOrCreateDeck(name);
  for (const f of fronts) col.addNote(NT_BASIC, [f, `back of ${f}`], [], deck.id);
  return deck;
}

function input(el: Element, value: string) {
  const input = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function textarea(el: Element, value: string) {
  const ta = el as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(ta, value);
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
}

describe('Browse structure (#115)', () => {
  it('has the large head, plain search, five wrapping chips and no deck:current', () => {
    expect(browse).toContain('<h2>Browse</h2>');
    expect(browse).toContain('Every card, searchable in plain words.');
    expect(browse).toContain('placeholder="Search cards"');
    expect(browse).toContain("splitQuery");
    expect(browse).not.toContain("?? 'deck:current'");
    expect(browse).toContain("label: 'All'");
    expect(browse).toContain("label: 'Due today'");
    expect(browse).toContain("label: 'New'");
    expect(browse).toContain("label: 'Learning'");
    expect(browse).toContain("label: 'Review'");
    expect(browse).not.toContain("label: 'Current deck'");
    // The old quick-query chips (Suspended, Buried, Marked, ...) are gone
    // from the row; the live test below pins exactly five chips.
    expect(css).toContain('.chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 16px; }');
    expect(css).toContain('.chip[aria-pressed="true"] { background: var(--label); color: var(--bg); }');
    expect(css).toContain('.search-field {');
    expect(css).toContain('border-radius: 14px;');
    expect(css).toContain('min-height: 46px;');
    // #270: the app's own clear button is the only x. The native WebKit
    // cancel button on type="search" must stay suppressed, or two clear
    // buttons render side by side (jsdom cannot paint the pseudo-element,
    // so pin the rule at source level).
    expect(css).toContain(".search-field input[type='search']::-webkit-search-cancel-button");
    expect(css).toContain(".search-field input[type='search']::-webkit-search-decoration");
    expect(browse).toContain('class="clear-search"');
  });

  it('shows every card by default, filters live, and counts shown vs matching', async () => {
    seedDeck('Words', ['apple', 'banana', 'cherry']);
    render(h(Browse, null), root);
    await tick();
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(3);
    expect(root.querySelector('.browse-count')?.textContent).toBe('3 cards shown');
    expect(root.querySelectorAll('.chip').length).toBe(5);
    expect(root.querySelector('.chip[aria-pressed="true"]')?.textContent).toBe('All');
    // Live search: typing narrows the list without a submit.
    input(root.querySelector('#browse-search')!, 'banana');
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(1);
    expect(root.querySelector('.card-row .front')?.textContent).toBe('banana');
    expect(root.querySelector('.browse-count')?.textContent).toBe('1 card matching');
    // Exactly one clear X is offered while text is present (#270).
    expect(root.querySelectorAll('.clear-search').length).toBe(1);
    // The clear X empties the field and restores the list.
    (root.querySelector('.clear-search') as HTMLButtonElement).click();
    await tick();
    expect((root.querySelector('#browse-search') as HTMLInputElement).value).toBe('');
    expect(root.querySelectorAll('.card-row').length).toBe(3);
    // The New chip filters to new cards; All restores.
    const chips = [...root.querySelectorAll('.chip')];
    (chips.find((c) => c.textContent === 'New') as HTMLButtonElement).click();
    await tick();
    expect(root.querySelector('.chip[aria-pressed="true"]')?.textContent).toBe('New');
    expect(root.querySelectorAll('.card-row').length).toBe(3);
    (chips.find((c) => c.textContent === 'All') as HTMLButtonElement).click();
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(3);
  });

  it('distinguishes image-occlusion rows by card position (#284)', async () => {
    const deck = col.getOrCreateDeck('Anatomy');
    // Three mask groups (c2 covers two shapes) plus a c0 annotation,
    // which generates no card. Every card renders the same header and
    // image, so without a detail line the rows are identical.
    const masks =
      '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.1:oi=1}}<br>' +
      '{{c2::image-occlusion:rect:left=.4:top=.1:width=.2:height=.1:oi=1}}<br>' +
      '{{c2::image-occlusion:ellipse:left=.7:top=.6:rx=.05:ry=.03:oi=1}}<br>' +
      '{{c3::image-occlusion:rect:left=.1:top=.8:width=.2:height=.1:oi=1}}<br>' +
      '{{c0::image-occlusion:text:left=.05:top=.05:text=Heart:scale=.5:fs=.05:oi=1}}<br>';
    col.addNote(
      NT_IMAGE_OCCLUSION,
      [masks, '<img src="heart.png">', 'Heart: name the structure', 'Aorta at the top.', ''],
      [],
      deck.id,
    );
    col.addNote(NT_BASIC, ['apple', 'back of apple'], [], deck.id);
    render(h(Browse, null), root);
    await tick();
    await tick();
    const rows = [...root.querySelectorAll('.card-row')];
    expect(rows.length).toBe(4);
    const fronts = rows.map((r) => r.querySelector('.front')?.textContent ?? '');
    const backs = rows.map((r) => r.querySelector('.back')?.textContent ?? '');
    expect(fronts.slice(0, 3).every((f) => f.includes('Heart: name the structure'))).toBe(true);
    expect(backs.slice(0, 3)).toEqual([
      'Card 1 of 3 · Aorta at the top.',
      'Card 2 of 3 · 2 masks · Aorta at the top.',
      'Card 3 of 3 · Aorta at the top.',
    ]);
    expect(new Set(backs.slice(0, 3)).size).toBe(3);
    // Other note types keep their plain front/back preview.
    expect(fronts[3]).toBe('apple');
    expect(backs[3]).toBe('back of apple');
  });

  it('names the image file on occlusion rows without Back Extra, counting past cloze gaps (#284)', async () => {
    const deck = col.getOrCreateDeck('Anatomy');
    // Cloze numbers with a gap (a deleted mask): positions among the
    // surviving groups are what the row reports.
    const masks =
      '{{c2::image-occlusion:rect:left=.1:top=.1:width=.2:height=.1}}<br>' +
      '{{c5::image-occlusion:rect:left=.4:top=.1:width=.2:height=.1}}<br>';
    col.addNote(NT_IMAGE_OCCLUSION, [masks, '<img src="lung%20diagram.png">', 'Name it', '', ''], [], deck.id);
    render(h(Browse, null), root);
    await tick();
    await tick();
    const backs = [...root.querySelectorAll('.card-row .back')].map((b) => b.textContent);
    expect(backs).toEqual(['Card 1 of 2 · lung diagram.png', 'Card 2 of 2 · lung diagram.png']);
  });

  it('shows the empty state when nothing matches', async () => {
    seedDeck('Words', ['apple']);
    render(h(Browse, null), root);
    await tick();
    await tick();
    input(root.querySelector('#browse-search')!, 'zzzz');
    await tick();
    expect(root.querySelector('.card-row')).toBeNull();
    expect(root.querySelector('.empty-state h4')?.textContent).toBe('No cards match');
    expect(root.querySelector('.empty-state p')?.textContent).toBe('Try a shorter search, or clear the filter.');
  });

  it('ignores a search persisted by a previous session (#271)', async () => {
    seedDeck('Words', ['apple', 'banana', 'cherry']);
    // Older versions stored the search in localStorage; opening Browse
    // in a new session must show the fresh all-cards view, not the
    // stale query and its single result.
    localStorage.setItem('browse.q', 'banana');
    localStorage.setItem('browse.filter', 'new');
    render(h(Browse, null), root);
    await tick();
    await tick();
    expect((root.querySelector('#browse-search') as HTMLInputElement).value).toBe('');
    expect(root.querySelector('.chip[aria-pressed="true"]')?.textContent).toBe('All');
    expect(root.querySelectorAll('.card-row').length).toBe(3);
    expect(root.querySelector('.browse-count')?.textContent).toBe('3 cards shown');
    // The legacy keys are dropped so the stale search cannot resurface.
    expect(localStorage.getItem('browse.q')).toBeNull();
    expect(localStorage.getItem('browse.filter')).toBeNull();
  });

  it('keeps the search across tab switches within a session, without persisting it (#271)', async () => {
    seedDeck('Words', ['apple', 'banana', 'cherry']);
    render(h(Browse, null), root);
    await tick();
    await tick();
    input(root.querySelector('#browse-search')!, 'banana');
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(1);
    // Typing must not write the search to localStorage, or it would
    // outlive the session; sort preferences still persist.
    expect(localStorage.getItem('browse.q')).toBeNull();
    expect(localStorage.getItem('browse.filter')).toBeNull();
    expect(localStorage.getItem('browse.sort')).toBe('added');
    // Leaving Browse unmounts it; coming back in the same session
    // restores the search instead of resetting it.
    render(null, root);
    render(h(Browse, null), root);
    await tick();
    await tick();
    expect((root.querySelector('#browse-search') as HTMLInputElement).value).toBe('banana');
    expect(root.querySelectorAll('.card-row').length).toBe(1);
    expect(root.querySelector('.browse-count')?.textContent).toBe('1 card matching');
  });

  it('opens the Edit-card sheet from a row tap for a plain Basic note', async () => {
    seedDeck('Words', ['apple']);
    render(h(Browse, null), root);
    await tick();
    await tick();
    (root.querySelector('.card-row') as HTMLButtonElement).click();
    await tick();
    expect(document.querySelector('.sheet-head h3')?.textContent).toBe('Edit card');
    expect((document.querySelector('#sheet-front') as HTMLTextAreaElement).value).toBe('apple');
    expect((document.querySelector('.sheet .primary-btn') as HTMLButtonElement).textContent).toBe('Save changes');
  });

  it('keeps the sort menu, search help and multi-select bulk actions', () => {
    expect(browse).toContain('aria-label="Sort"');
    expect(browse).toContain("navigate('help/search')");
    expect(browse).toContain("'Select'");
    expect(browse).toContain('bulk-bar');
    expect(browse).toContain('Delete');
  });
});

describe('Stats tiles, chart and forecast (real data only)', () => {
  it('renders the five tiles from review data, with zeros before any study', async () => {
    seedDeck('Words', ['apple', 'banana']);
    render(h(Stats, null), root);
    await tick();
    await tick();
    expect(root.querySelector('.large-head h2')?.textContent).toBe('Stats');
    const tiles = [...root.querySelectorAll('.stat-tile')];
    expect(tiles.length).toBe(5);
    const byLabel = (label: string) => tiles.find((t) => t.querySelector('span')?.textContent === label);
    expect(byLabel('Current streak')?.querySelector('b')?.textContent).toBe('0 days');
    expect(byLabel('Retention, 30 days')?.querySelector('b')?.textContent).toBe('—');
    expect(byLabel('Days studied this week')?.querySelector('b')?.textContent).toBe('0 days');
    expect(byLabel('Reviews today')?.querySelector('b')?.textContent).toBe('0');
    expect(byLabel('Study time today')?.querySelector('b')?.textContent).toBe('0s');
    expect(root.querySelector('.chart-card h4')?.textContent).toBe('Reviews this week');
    expect(root.querySelectorAll('.bars .bar').length).toBe(7);
    expect(root.querySelector('.coming-up-head h3')?.textContent).toBe('Coming up');
    expect(root.querySelector('.forecast-empty')?.textContent).toBe('Nothing due in the next 7 days.');
    // The detailed sections below are kept, not removed.
    expect(root.textContent).toContain('Today');
    expect(root.textContent).toContain('Future due');
    expect(root.textContent).toContain('Card counts');
  });

  it('counts today’s answers, the streak and the week chart after studying', async () => {
    const deck = seedDeck('Words', ['apple', 'banana', 'cherry']);
    const s = col.startSession(deck.id);
    for (let i = 0; i < 3; i++) {
      const n = col.nextCard(s);
      if (n.kind !== 'card') throw new Error('expected card');
      col.answer(n.card.id, 3, 30_000, s);
    }
    render(h(Stats, null), root);
    await tick();
    await tick();
    const tiles = [...root.querySelectorAll('.stat-tile')];
    const byLabel = (label: string) => tiles.find((t) => t.querySelector('span')?.textContent === label);
    expect(byLabel('Current streak')?.querySelector('b')?.textContent).toBe('1 day');
    expect(byLabel('Reviews today')?.querySelector('b')?.textContent).toBe('3');
    expect(byLabel('Study time today')?.querySelector('b')?.textContent).toBe('1 min');
    expect(byLabel('Days studied this week')?.querySelector('b')?.textContent).toBe('1 day');
    const bars = [...root.querySelectorAll('.bars .bar')];
    expect(bars.length).toBe(7);
    expect(bars[6].classList.contains('today')).toBe(true);
    expect(bars[6].getAttribute('data-value')).toBe('3');
    expect(root.querySelector('.chart-card p')?.textContent).toContain('3 today, your best day this week.');
  });

  it('shows the coming week’s due cards once a card graduates', async () => {
    const deck = seedDeck('Words', ['apple']);
    const s = col.startSession(deck.id);
    // Two Goods graduate the card. The first Good puts it on the 10m
    // learning step (fuzzed, so advance 15m to be safely past it) —
    // advancing the clock avoids depending on learn-ahead.
    let n = col.nextCard(s);
    if (n.kind !== 'card') throw new Error('expected card');
    col.answer(n.card.id, 3, 1000, s);
    now += 15 * 60_000;
    n = col.nextCard(s);
    if (n.kind !== 'card') throw new Error('expected card back');
    col.answer(n.card.id, 3, 1000, s);
    expect(col.nextCard(s).kind).toBe('done');
    render(h(Stats, null), root);
    await tick();
    await tick();
    const rows = [...root.querySelectorAll('.forecast-row')];
    expect(rows.length).toBe(7);
    expect(rows.some((r) => r.querySelector('.f-num')?.textContent === '1')).toBe(true);
    expect(root.querySelector('.forecast-empty')).toBeNull();
  });

  it('pins the chart and forecast styling to the mockup', () => {
    expect(css).toContain('.stats-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }');
    expect(css).toContain('.stat-tile { background: var(--card); border-radius: 24px;');
    expect(css).toContain('.chart-card { background: var(--card); border-radius: 24px;');
    expect(css).toContain('.bar { width: 100%; max-width: 34px; border-radius: 9px 9px 5px 5px;');
    expect(css).toContain('.bar.today { background: var(--accent-bright); }');
    expect(css).toContain('.forecast-row { display: flex; align-items: center; gap: 12px; padding: 14px 18px;');
    expect(css).toContain('.forecast-row .f-bar { width: 92px; height: 7px; border-radius: 4px;');
    expect(stats).toContain('transitionDelay: `${i * 55}ms`');
  });
});

describe('Learn ahead default (#110)', () => {
  it('defaults to off', () => {
    expect(DEFAULT_SETTINGS.learnAheadMins).toBe(0);
    expect(collection).toContain('learnAheadMins: 0,');
  });

  it('a fresh collection has learn-ahead off', async () => {
    const fresh = new Collection(new MemoryPersistence());
    await fresh.load();
    expect(fresh.settings.learnAheadMins).toBe(0);
  });

  it('a user who explicitly set a value keeps it across reload', async () => {
    const persistence = new MemoryPersistence();
    const first = new Collection(persistence);
    await first.load();
    first.saveSettings({ learnAheadMins: 45 });
    await first.flush();
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.settings.learnAheadMins).toBe(45);
  });

  it('migrates a stored old-default 20 to 0, once (#110 follow-up)', async () => {
    // Seed the stored settings exactly as an old profile has them: the full
    // object with the old default 20 baked in, and no migration flag.
    const persistence = new MemoryPersistence();
    await persistence.write(
      new Map([['meta', new Map([['settings', { key: 'settings', value: { ...DEFAULT_SETTINGS, learnAheadMins: 20 } }]])]]),
      new Map(),
    );
    const migrated = new Collection(persistence);
    await migrated.load();
    expect(migrated.settings.learnAheadMins).toBe(0);
    await migrated.flush();
    // The migration flag persisted, so a second load does not re-run it.
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.settings.learnAheadMins).toBe(0);
    // A 20 set deliberately after the migration survives: the flag is set.
    reloaded.saveSettings({ learnAheadMins: 20 });
    await reloaded.flush();
    const again = new Collection(persistence);
    await again.load();
    expect(again.settings.learnAheadMins).toBe(20);
  });

  it('a stored non-default value survives the migration untouched', async () => {
    const persistence = new MemoryPersistence();
    await persistence.write(
      new Map([['meta', new Map([['settings', { key: 'settings', value: { ...DEFAULT_SETTINGS, learnAheadMins: 45 } }]])]]),
      new Map(),
    );
    const loaded = new Collection(persistence);
    await loaded.load();
    expect(loaded.settings.learnAheadMins).toBe(45);
    await loaded.flush();
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.settings.learnAheadMins).toBe(45);
  });

  it('the Settings switch reflects the value and restores the last value when turned back on', async () => {
    render(h(SettingsScreen, { onShowTutorial: () => {} }), root);
    await tick();
    await tick();
    const sw = root.querySelector('input[aria-label="Learn ahead"]') as HTMLInputElement;
    expect(sw).not.toBeNull();
    expect(sw.checked).toBe(false);
    expect(settings).toContain('With Learn ahead off, finishing your due cards shows a clear');
    expect(settings).toContain('never silently comes straight back');
    // On: restores the previous default of 20.
    sw.click();
    await tick();
    expect(col.settings.learnAheadMins).toBe(20);
    expect((root.querySelector('input[aria-label="Learn ahead"]') as HTMLInputElement).checked).toBe(true);
    // Off: back to 0.
    (root.querySelector('input[aria-label="Learn ahead"]') as HTMLInputElement).click();
    await tick();
    expect(col.settings.learnAheadMins).toBe(0);
  });
});

describe('Settings screen', () => {
  it('keeps every group and the new Your data / About rows', async () => {
    // The Review group, tap zones, swipe gestures and the advanced rows
    // only render with Advanced on; the Account group only renders when
    // signed in, which the test environment is not.
    col.saveSettings({ simpleMode: false });
    render(h(SettingsScreen, { onShowTutorial: () => {} }), root);
    await tick();
    await tick();
    const text = root.textContent ?? '';
    for (const label of [
      'Mode',
      // 'Study tips' is simple-mode only; see the stepper test below.
      'Sync',
      'Storage',
      'Appearance',
      'Study',
      'Your data',
      'About',
      'Review',
      'Tap zones — question side',
      'Tap zones — answer side',
      'Swipe gestures',
      'Collection',
      'Legal',
    ]) {
      expect(text).toContain(label);
    }
    for (const row of [
      'Advanced',
      'Theme',
      'Card font size',
      // 'New cards per day' is the simple-mode stepper; see below.
      'Learn ahead',
      'Play audio automatically',
      'Back up now',
      'Export all decks',
      'Scheduling',
      'Check for updates',
      'Scheduler',
      'Show next interval on buttons',
      'Show remaining card count',
      'Interval fuzz',
      'Next day starts at (hour)',
      'Learn ahead limit (minutes)',
      'New cards ignore review limit',
      'Deck option presets',
      'Tags',
      'Note types',
      'Import / export / backup',
      'Keyboard shortcuts',
      'Show tutorial',
      'Erase local data',
      'GPL-3.0-only license',
      'Corresponding Source',
      'Portions copyright © 2026 Steven Farless, Mark Lynch and other contributors',
    ]) {
      expect(text).toContain(row);
    }
    expect(root.querySelector('.version-line')).not.toBeNull();
    expect(root.querySelector('.version-line')?.textContent).toContain('GitHub');
  });

  it('links the Corresponding Source pinned to the build commit', async () => {
    render(h(SettingsScreen, { onShowTutorial: () => {} }), root);
    await tick();
    await tick();
    const link = [...root.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Corresponding Source'),
    ) as HTMLAnchorElement;
    expect(link).toBeTruthy();
    // Vite injects the build commit (git HEAD locally, github.sha in
    // CI); `main` is the no-git-metadata fallback.
    expect(link.href).toMatch(
      /^https:\/\/github\.com\/stevenfarless\/flashcards\/tree\/(?:[0-9a-f]{40}|main)$/,
    );
    expect(link.textContent).toContain('GPL-3.0-only');
    expect(root.textContent).not.toContain('GNU GPL v3.0');
  });

  it('steps new cards per day by 5 within 0–60 from the real default of 10', async () => {
    render(h(SettingsScreen, { onShowTutorial: () => {} }), root);
    await tick();
    await tick();
    const stepper = root.querySelector('.stepper')!;
    expect(stepper.querySelector('output')?.textContent).toBe('10');
    // Simple mode also shows the Study tips group.
    expect(root.textContent).toContain('Study tips');
    expect(root.textContent).toContain('New cards per day');
    (stepper.querySelectorAll('button')[1] as HTMLButtonElement).click();
    await tick();
    expect(col.configs.get(DEFAULT_CONFIG_ID)!.newPerDay).toBe(15);
    (stepper.querySelectorAll('button')[0] as HTMLButtonElement).click();
    await tick();
    (stepper.querySelectorAll('button')[0] as HTMLButtonElement).click();
    await tick();
    expect(col.configs.get(DEFAULT_CONFIG_ID)!.newPerDay).toBe(5);
  });

  it('links the iPhone storage guide in the Storage group', async () => {
    render(h(SettingsScreen, { onShowTutorial: () => {} }), root);
    await tick();
    await tick();
    const link = root.querySelector('a[href*="docs/ios-storage.md"]') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.textContent).toContain('iPhone storage guide');
  });

  it('pins the settings styling to the mockup', () => {
    expect(css).toContain('.set-group-label { font-size: 12.5px; font-weight: 700; letter-spacing: .05em;');
    expect(css).toContain('.set-row {');
    expect(css).toContain('min-height: 58px;');
    expect(css).toContain('.set-row + .set-row::before { content: ""; position: absolute; top: 0; left: 63px;');
    expect(css).toContain('.set-icon { width: 34px; height: 34px; border-radius: 9px;');
    expect(css).toContain('.segmented button[aria-pressed="true"] { background: var(--seg-active);');
    expect(css).toContain('.stepper button {');
    expect(css).toContain('width: 44px; height: 44px;');
    expect(css).toContain('.set-foot { font-size: 13px;');
    expect(css).toContain('.version-line { text-align: center; font-size: 12.5px;');
    expect(css).toContain('.switch { position: relative; width: 52px; height: 32px;');
    expect(css).toContain('.switch input:checked + span { background: #30d158; }');
  });
});

describe('Add/Edit card sheet (#116)', () => {
  it('has one Add card label, disabled until Front and Back are filled', async () => {
    seedDeck('Words', []);
    render(h(CardSheet, { onClose: () => {} }), root);
    await tick();
    const primary = root.querySelector('.sheet .primary-btn') as HTMLButtonElement;
    expect(primary.textContent).toBe('Add card');
    expect(root.querySelectorAll('.sheet .primary-btn').length).toBe(1);
    expect(primary.disabled).toBe(true);
    textarea(root.querySelector('#sheet-front')!, 'hola');
    textarea(root.querySelector('#sheet-back')!, 'hello');
    await tick();
    expect(primary.disabled).toBe(false);
    expect(root.querySelector('.sheet-head h3')?.textContent).toBe('New card');
    expect(root.querySelector('.sheet-cancel')?.textContent).toBe('Cancel');
    expect(root.querySelector('.sheet-spacer')).not.toBeNull();
  });

  it('defaults the Deck select to the current deck and saves there', async () => {
    const a = seedDeck('Alpha', []);
    seedDeck('Beta', []);
    col.saveSettings({ currentDeckId: a.id });
    let closed = false;
    render(h(CardSheet, { onClose: () => (closed = true) }), root);
    await tick();
    const select = root.querySelector('#sheet-deck') as HTMLSelectElement;
    expect(Number(select.value)).toBe(a.id);
    textarea(root.querySelector('#sheet-front')!, 'hola');
    textarea(root.querySelector('#sheet-back')!, 'hello');
    await tick();
    (root.querySelector('.sheet .primary-btn') as HTMLButtonElement).click();
    await tick();
    expect(closed).toBe(true);
    expect(col.counts(a.id)).toEqual({ new: 1, learn: 0, review: 0 });
    expect(sheets).toContain('Card added to ${name}');
  });

  it('edits a Basic note in place with Save changes', async () => {
    const deck = seedDeck('Words', ['apple']);
    const noteId = [...col.notes.values()][0].id;
    let closed = false;
    render(h(CardSheet, { noteId, onClose: () => (closed = true) }), root);
    await tick();
    expect((root.querySelector('#sheet-front') as HTMLTextAreaElement).value).toBe('apple');
    expect(root.querySelector('#sheet-deck')).toBeNull();
    textarea(root.querySelector('#sheet-back')!, 'a fruit');
    await tick();
    (root.querySelector('.sheet .primary-btn') as HTMLButtonElement).click();
    await tick();
    expect(closed).toBe(true);
    expect(col.notes.get(noteId)!.fields[1]).toBe('a fruit');
    expect(col.cards.size).toBe(1);
    void deck;
  });
});

describe('New deck / rename prompt sheet', () => {
  it('offers six swatches with green selected, and creates the deck with its colour', async () => {
    let closed = false;
    render(h(DeckPromptSheet, { mode: 'new', onClose: () => (closed = true) }), root);
    await tick();
    const swatches = [...root.querySelectorAll('.color-swatch')];
    expect(swatches.length).toBe(6);
    expect(swatches.find((s) => s.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label')).toBe(
      'Color #1e8a49',
    );
    const primary = root.querySelector('.sheet .primary-btn') as HTMLButtonElement;
    expect(primary.textContent).toBe('Create deck');
    expect(primary.disabled).toBe(true);
    input(root.querySelector('#sheet-deck-name')!, 'Spanish');
    await tick();
    expect(primary.disabled).toBe(false);
    primary.click();
    await tick();
    expect(closed).toBe(true);
    const deck = col.deckByName('Spanish')!;
    expect(deck).toBeDefined();
    expect(deck.color).toBe('#1e8a49');
    expect(deckColor(deck)).toBe('#1e8a49');
    expect(col.counts(deck.id)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  it('picks another swatch, and rename hides the colour row', async () => {
    const deck = seedDeck('Old', []);
    render(h(DeckPromptSheet, { mode: 'new', onClose: () => {} }), root);
    await tick();
    const swatches = [...root.querySelectorAll('.color-swatch')];
    (swatches[0] as HTMLButtonElement).click();
    await tick();
    expect(swatches[0].classList.contains('selected')).toBe(true);
    render(null, root);
    render(h(DeckPromptSheet, { mode: 'rename', deckId: deck.id, onClose: () => {} }), root);
    await tick();
    expect((root.querySelector('#sheet-deck-name') as HTMLInputElement).value).toBe('Old');
    expect(root.querySelector('.color-swatch')).toBeNull();
    expect(root.querySelector('.sheet .primary-btn')?.textContent).toBe('Save name');
  });

  it('a stored deck colour wins over the id-derived colour', () => {
    const deck = col.getOrCreateDeck('Plain');
    expect(deckColor(deck)).not.toBe('#d96c00');
    const coloured = col.getOrCreateDeck('Coloured', 1, '#d96c00');
    expect(deckColor(coloured)).toBe('#d96c00');
  });
});

describe('Update checker (issue #123)', () => {
  const fake = (over: Partial<ServiceWorkerLike> = {}): ServiceWorkerLike => ({
    update: async () => {},
    installing: null,
    waiting: null,
    ...over,
  });

  it('reports up to date, ready, downloading and offline plainly', async () => {
    await expect(checkForUpdate({ registration: null, applyUpdate: () => {} })).resolves.toEqual({ status: 'unsupported' });
    await expect(checkForUpdate({ registration: fake(), applyUpdate: () => {} }, { pollMs: 0 })).resolves.toEqual({
      status: 'up-to-date',
    });
    await expect(
      checkForUpdate({ registration: fake({ waiting: {} }), applyUpdate: () => {} }, { pollMs: 0 }),
    ).resolves.toEqual({ status: 'ready' });
    await expect(
      checkForUpdate({ registration: fake({ installing: {} }), applyUpdate: () => {} }, { pollMs: 0 }),
    ).resolves.toEqual({ status: 'available' });
    await expect(
      checkForUpdate(
        { registration: fake({ update: async () => { throw new Error('offline'); } }), applyUpdate: () => {} },
        { pollMs: 0 },
      ),
    ).resolves.toEqual({ status: 'offline' });
    expect(updateStatusText('ready')).toContain('Update ready');
    expect(updateStatusText('up-to-date')).toContain('up to date');
    expect(updateStatusText('offline')).toContain('offline');
    expect(updateStatusText('unsupported')).toContain('aren’t available');
  });

  it('the Settings row is a quiet manual check, not a banner or badge', () => {
    expect(settings).toContain('Check for updates');
    expect(settings).toContain('updateStatusText');
    expect(app).not.toContain('update-badge');
    expect(css).not.toContain('.update-badge');
  });
});

describe('Carry-over nits and sheet chrome', () => {
  it('the Shortcuts help page omits the nav-add', async () => {
    render(h(ShortcutsHelp, null), root);
    await tick();
    expect(root.querySelector('.nav-add')).toBeNull();
    expect(settings).toContain('add={false}');
  });

  it('the sidebar search kbd is Ctrl+K off Mac', () => {
    expect(app).toContain('Ctrl+K');
    expect(app).toContain('⌘K');
    expect(app).toContain('/Mac|iPhone|iPad/');
  });

  it('toasts sit above the tab bar and auto-hide at 3.2s (5.2s with an action)', () => {
    expect(state).toContain('action ? 5200 : 3200');
    expect(css).toContain('bottom: calc(112px + var(--safe-bottom));');
    expect(css).toContain('.toast { bottom: 34px; }');
    expect(css).toContain('border-radius: 999px;');
    expect(css).toContain('background: rgba(28, 28, 32, .92);');
  });

  it('sheets use the mockup chrome on phone and centred modals on desktop', () => {
    expect(css).toContain('background: rgba(8, 8, 14, .44);');
    expect(css).toContain('border-radius: 30px 30px 0 0;');
    expect(css).toContain('max-height: 92dvh;');
    expect(css).toContain('.sheet-head h3 { flex: 1; font-size: 21px;');
    expect(css).toContain('.sheet-head .sheet-cancel { color: var(--accent); font-size: 16.5px;');
    expect(css).toContain('.sheet-head .sheet-spacer { min-width: 64px; }');
    expect(css).toContain('.sheet .grabber { width: 38px; height: 5px;');
    expect(css).toContain('width: min(540px, calc(100% - 48px)); border-radius: 28px;');
    expect(css).toContain('.color-swatch.selected { outline: 2.5px solid var(--accent);');
  });

  it('focus rings never linger on non-interactive text', () => {
    expect(css).toContain('.screen :focus:not(:focus-visible) { outline: none; }');
    expect(css).toContain('.screen, .screen * { -webkit-tap-highlight-color: transparent; }');
  });

  it('desktop Browse is a table and desktop Stats/Settings follow the spec', () => {
    expect(css).toContain('grid-template-columns: 1.15fr 1.35fr 150px 110px;');
    expect(css).toContain('.stats-grid { grid-template-columns: repeat(4, 1fr); gap: 14px; }');
    expect(css).toContain('.stats-cols { display: grid; grid-template-columns: 1.5fr 1fr; gap: 14px;');
    expect(css).toContain('.settings-wrap { max-width: 720px; }');
  });
});
