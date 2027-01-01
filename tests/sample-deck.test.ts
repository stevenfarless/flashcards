/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import {
  SAMPLE_CARDS,
  SAMPLE_DECK_NAME,
  SAMPLE_DECK_TAG,
  addSampleDeck,
  dismissOnboarding,
  shouldShowOnboarding,
} from '../src/core/sampleDeck';
import { col, useAddCardSheet } from '../src/ui/state';
import { DeckList } from '../src/ui/DeckList';

// First-run onboarding (#315): a removable built-in sample deck plus
// Study sample / Import / Create choices on an empty collection. The
// panel must never nag anyone who already has cards, and must not come
// back after the sample deck is removed or the panel is dismissed.

const T0 = new Date(2026, 9, 29, 12, 0, 0).getTime();
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

async function freshCollection(persistence = new MemoryPersistence()) {
  const c = new Collection(persistence);
  c.clock = () => T0;
  await c.load();
  return c;
}

describe('sample deck content', () => {
  it('is ten original cards that teach the four grades in plain words', () => {
    expect(SAMPLE_CARDS).toHaveLength(10);
    const fronts = SAMPLE_CARDS.map(([front]) => front);
    expect(new Set(fronts).size).toBe(fronts.length);
    for (const [front, back] of SAMPLE_CARDS) {
      expect(front.trim()).not.toBe('');
      expect(back.trim()).not.toBe('');
      expect(`${front} ${back}`).not.toMatch(/\bAI\b/);
    }
    const all = SAMPLE_CARDS.flat().join(' ');
    for (const grade of ['Again', 'Hard', 'Good', 'Easy']) expect(all).toContain(grade);
  });
});

describe('addSampleDeck', () => {
  it('creates a normal deck with every card due on day one', async () => {
    const c = await freshCollection();
    expect(shouldShowOnboarding(c)).toBe(true);
    const deck = addSampleDeck(c);
    expect(deck.name).toBe(SAMPLE_DECK_NAME);
    expect(deck.description).toContain('Delete it');
    expect(c.notes.size).toBe(SAMPLE_CARDS.length);
    expect(c.cards.size).toBe(SAMPLE_CARDS.length);
    for (const note of c.notes.values()) expect(note.tags).toContain(SAMPLE_DECK_TAG);
    // The default preset allows 10 new cards a day, so a first-time user
    // can grade the whole deck in the first session.
    expect(c.counts(deck.id).new).toBe(SAMPLE_CARDS.length);
    expect(c.settings.onboardingDismissed).toBe(true);
    expect(shouldShowOnboarding(c)).toBe(false);
  });

  it('is idempotent: adding twice does not duplicate the deck', async () => {
    const c = await freshCollection();
    const first = addSampleDeck(c);
    const second = addSampleDeck(c);
    expect(second.id).toBe(first.id);
    expect(c.cards.size).toBe(SAMPLE_CARDS.length);
    expect([...c.decks.values()].filter((d) => d.name === SAMPLE_DECK_NAME)).toHaveLength(1);
  });

  it('fills a pre-existing empty deck of the same name instead of duplicating it', async () => {
    const c = await freshCollection();
    const mine = c.getOrCreateDeck('sample deck');
    const deck = addSampleDeck(c);
    expect(deck.id).toBe(mine.id);
    expect(c.cards.size).toBe(SAMPLE_CARDS.length);
    expect([...c.decks.values()].filter((d) => d.name.toLowerCase() === 'sample deck')).toHaveLength(1);
  });

  it('does not reappear after the sample deck is removed', async () => {
    const persistence = new MemoryPersistence();
    const c = await freshCollection(persistence);
    const deck = addSampleDeck(c);
    c.deleteDeck(deck.id);
    expect(c.cards.size).toBe(0);
    expect(c.notes.size).toBe(0);
    expect(shouldShowOnboarding(c)).toBe(false);
    await c.flush();
    const reloaded = await freshCollection(persistence);
    expect(reloaded.settings.onboardingDismissed).toBe(true);
    expect(shouldShowOnboarding(reloaded)).toBe(false);
  });
});

describe('shouldShowOnboarding', () => {
  it('never shows for a collection that already has cards', async () => {
    const c = await freshCollection();
    const deck = c.getOrCreateDeck('Spanish');
    c.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    expect(c.settings.onboardingDismissed).toBe(false);
    expect(shouldShowOnboarding(c)).toBe(false);
  });

  it('stays dismissed across a reload', async () => {
    const persistence = new MemoryPersistence();
    const c = await freshCollection(persistence);
    dismissOnboarding(c);
    expect(shouldShowOnboarding(c)).toBe(false);
    await c.flush();
    const reloaded = await freshCollection(persistence);
    expect(shouldShowOnboarding(reloaded)).toBe(false);
  });
});

describe('Decks screen onboarding panel', () => {
  let root: HTMLElement;

  beforeEach(async () => {
    await col.wipe();
    col.clock = () => T0;
    location.hash = '#/';
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
    document.body.querySelectorAll('.backdrop').forEach((el) => el.remove());
  });

  function buttonWith(text: string) {
    return [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  }

  it('offers Study sample / Import / Create instead of the empty summary', async () => {
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.onboarding')).not.toBeNull();
    expect(root.querySelector('.summary')).toBeNull();
    expect(root.querySelector('.no-cards')).toBeNull();
    expect(buttonWith('Study the sample deck')).toBeDefined();
    expect(buttonWith('Import a deck')).toBeDefined();
    expect(buttonWith('Create your own cards')).toBeDefined();
  });

  it('Study the sample deck goes straight to a card to grade', async () => {
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    buttonWith('Study the sample deck')!.click();
    await tick();
    const deck = col.deckByName(SAMPLE_DECK_NAME)!;
    expect(deck).toBeDefined();
    expect(col.cards.size).toBe(SAMPLE_CARDS.length);
    expect(location.hash).toBe(`#/study/${deck.id}`);
  });

  it('Not now dismisses the panel and brings back the plain empty state', async () => {
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    buttonWith('Not now')!.click();
    await tick();
    expect(root.querySelector('.onboarding')).toBeNull();
    expect(root.querySelector('.summary')).not.toBeNull();
    expect(root.querySelector('.no-cards')).not.toBeNull();
    expect(col.settings.onboardingDismissed).toBe(true);
    // Focus moves to the empty state's Import button, not dropped to
    // the body. Assert an enabled target: jsdom lets a disabled button
    // take focus, real browsers do not.
    const focused = document.activeElement as HTMLButtonElement;
    expect(focused.textContent).toContain('Import');
    expect(focused.disabled).toBe(false);
  });

  it('Import a deck goes to the Import screen', async () => {
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    buttonWith('Import a deck')!.click();
    await tick();
    expect(location.hash).toBe('#/import');
  });

  it('Create your own cards opens the add-card sheet', async () => {
    // App renders the sheet from the add-card bus; probe the bus the
    // same way App does.
    function Probe() {
      const [sheet] = useAddCardSheet();
      return h('div', { class: 'sheet-probe' }, sheet ? 'open' : 'closed');
    }
    render(h('div', null, h(DeckList, { tree: undefined }), h(Probe, {})), root);
    await tick();
    expect(root.querySelector('.sheet-probe')?.textContent).toBe('closed');
    buttonWith('Create your own cards')!.click();
    await tick();
    expect(root.querySelector('.sheet-probe')?.textContent).toBe('open');
  });

  it('does not show once the user has a card of their own', async () => {
    const deck = col.getOrCreateDeck('Spanish');
    col.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    render(h(DeckList, { tree: undefined }), root);
    await tick();
    expect(root.querySelector('.onboarding')).toBeNull();
    expect(root.querySelector('.summary')).not.toBeNull();
  });
});
