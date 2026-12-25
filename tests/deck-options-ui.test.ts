/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DEFAULT_DECK_ID } from '../src/core/collection';
import { NT_BASIC } from '../src/core/notetypes';
import { CardState, RevlogType, type Revlog } from '../src/core/types';
import { col, useToast } from '../src/ui/state';
import { DeckOptions, Presets } from '../src/ui/DeckOptions';

// #227: the Reschedule confirmation promises "Undo reverses it", so the
// result toast must offer a working Undo; an unused preset must be
// removable from the Presets list (it cannot be opened for options).

const DAY = 86_400_000;
const tick = () => new Promise<void>((r) => setTimeout(r, 50));
let root: HTMLElement;

function ToastProbe() {
  const [state] = useToast();
  if (!state) return null;
  return h(
    'div',
    { class: 'toast-probe' },
    h('span', null, state.msg),
    state.action ? h('button', { onClick: () => state.action!.run() }, state.action.label) : null,
  );
}

function buttonWith(text: string, exact = false): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) =>
    exact ? b.textContent?.trim() === text : b.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button matching ${JSON.stringify(text)}`);
  return found as HTMLButtonElement;
}

/** One review card with stale scheduling, so reschedule-all changes it. */
function seedStaleReviewCard(): number {
  const note = col.addNote(NT_BASIC, ['q', 'a'], [], DEFAULT_DECK_ID);
  const card = col.cardsOfNote(note.id)[0];
  const lastReview = Date.now() - 20 * DAY;
  const row = (id: number, ease: 3, type: RevlogType, ivl: number): Revlog => ({
    id,
    cardId: card.id,
    occurredAt: id,
    ease,
    ivl,
    lastIvl: 0,
    factor: 500,
    time: 0,
    type,
    eventId: `ev-${id}`,
    v: 1,
  });
  col.bulk('seed', (api) => {
    api.putCard({ ...card, state: CardState.Review, due: col.today + 999, ivl: 999, ease: 2.5, reps: 3, lastReview });
    api.putRevlog(row(lastReview - 13 * DAY, 3, RevlogType.Learn, -600));
    api.putRevlog(row(lastReview - 10 * DAY, 3, RevlogType.Review, 3));
    api.putRevlog(row(lastReview, 3, RevlogType.Review, 10));
  });
  return card.id;
}

beforeEach(async () => {
  await col.wipe();
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('reschedule toast Undo (#227)', () => {
  it('offers Undo after rescheduling and restores the previous scheduling', async () => {
    const cardId = seedStaleReviewCard();
    const before = { ...col.cards.get(cardId)! };
    render(h('div', null, h(DeckOptions, { deckId: DEFAULT_DECK_ID }), h(ToastProbe, null)), root);
    await tick();

    buttonWith('Reschedule cards').click();
    await tick();
    expect(document.body.textContent).toContain('Undo reverses it');
    buttonWith('Reschedule', true).click();
    await tick();

    expect(col.cards.get(cardId)!.due).not.toBe(before.due);
    const probe = root.querySelector('.toast-probe');
    expect(probe?.textContent).toContain('Rescheduled 1 of 1 review cards');
    buttonWith('Undo', true).click();
    await tick();
    const restored = col.cards.get(cardId)!;
    expect(restored.due).toBe(before.due);
    expect(restored.ivl).toBe(before.ivl);
    expect(restored.stability).toBeUndefined();
  });

  it('offers no Undo when rescheduling changed nothing', async () => {
    seedStaleReviewCard();
    // First run (collection layer) makes the second a no-change run; a
    // toast Undo then would reverse this earlier operation instead.
    col.rescheduleAllFsrs(col.configFor(DEFAULT_DECK_ID).id);
    render(h('div', null, h(DeckOptions, { deckId: DEFAULT_DECK_ID }), h(ToastProbe, null)), root);
    await tick();

    buttonWith('Reschedule cards').click();
    await tick();
    buttonWith('Reschedule', true).click();
    await tick();

    const probe = root.querySelector('.toast-probe');
    expect(probe?.textContent).toContain('Rescheduled 0 of 1 review cards');
    expect(probe?.querySelector('button')).toBeNull();
  });
});

describe('optimizer ignore-reviews-before (#228)', () => {
  it('shows the fitted review count and updates it with the cutoff', async () => {
    seedStaleReviewCard(); // learn + 2 later reviews: 2 loss-contributing
    render(h(DeckOptions, { deckId: DEFAULT_DECK_ID }), root);
    await tick();
    expect(root.textContent).toContain('2 reviews will be used');

    const input = root.querySelector<HTMLInputElement>('input[type="date"]')!;
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    input.value = todayStr;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();

    // All seeded reviews predate today, so none are fitted; the cutoff
    // persists on the preset.
    expect(root.textContent).toContain('0 reviews will be used');
    expect(col.configFor(DEFAULT_DECK_ID).ignoreReviewsBefore).toBe(todayStr);

    buttonWith('Clear', true).click();
    await tick();
    expect(root.textContent).toContain('2 reviews will be used');
    expect(col.configFor(DEFAULT_DECK_ID).ignoreReviewsBefore).toBeUndefined();
  });
});

describe('unused preset removal (#227)', () => {
  it('removes an orphan preset from the Presets list after confirmation', async () => {
    const orphan = col.addConfig('Orphan preset');
    render(h('div', null, h(Presets, null), h(ToastProbe, null)), root);
    await tick();
    expect(root.textContent).toContain('Orphan preset');

    buttonWith('Orphan preset').click();
    await tick();
    expect(document.body.textContent).toContain('Remove preset?');
    buttonWith('Remove', true).click();
    await tick();

    expect(col.configs.has(orphan.id)).toBe(false);
    // The row is gone; the confirmation toast still names the preset.
    expect([...root.querySelectorAll('button')].some((b) => b.textContent?.includes('Orphan preset'))).toBe(false);
    expect(root.querySelector('.toast-probe')?.textContent).toContain('Preset "Orphan preset" removed');
  });
});
