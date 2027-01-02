/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { h, render, type ComponentChildren } from 'preact';
import { AuthScreen } from '../src/ui/Auth';
import { SettingsScreen } from '../src/ui/Settings';
import { TrustScreen } from '../src/ui/Trust';
import { session } from '../src/ui/session';

// Trust surface (#317): the page a cautious user reads before creating
// an account. It must answer who operates the app, where data lives,
// what is never collected, how to export everything and leave, and what
// happens if hosted sync ends — without inventing commitments (no
// shutdown notice period, no availability guarantee).

const tick = () => new Promise<void>((r) => setTimeout(r, 50));

let root: HTMLElement;

function mount(node: ComponentChildren) {
  root = document.createElement('div');
  document.body.appendChild(root);
  render(node, root);
  return root;
}

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('TrustScreen', () => {
  it('answers who runs this, where data lives, and what is never collected', async () => {
    mount(h(TrustScreen, null));
    await tick();
    const text = root.textContent ?? '';
    // Operator and contact. The operator is not named on this page
    // (#355); accountability is the contact route below.
    expect(text).toContain('One person runs it');
    expect(text).not.toContain('Steven Farless');
    expect(text).toContain('matter-ember-water@duck.com');
    expect(root.querySelector('a[href="mailto:matter-ember-water@duck.com"]')).not.toBeNull();
    // Data locations: device first, Firestore only when signed in.
    expect(text).toContain('IndexedDB');
    expect(text).toContain('Cloud Firestore');
    expect(text).toContain('Without an account, this is the only copy');
    // Media never syncs.
    expect(text).toContain('Images, audio and fonts never sync');
    // Never collected.
    expect(text).toContain('No ads, analytics, tracking, telemetry');
    // Deletion paths, distinguished.
    expect(text).toContain('Erase local data');
    expect(text).toContain('Delete account');
    // Self-hosting escape hatch, linked.
    expect(
      root.querySelector('a[href="https://github.com/stevenfarless/flashcards/blob/main/docs/self-hosting.md"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('a[href="https://github.com/stevenfarless/flashcards/blob/main/docs/privacy.md"]'),
    ).not.toBeNull();
  });

  it('makes export prominent and invents no shutdown commitment', async () => {
    mount(h(TrustScreen, null));
    await tick();
    const text = root.textContent ?? '';
    expect(text).toContain('Export everything and leave');
    expect(text).toContain('Full JSON backup');
    expect(text).toContain('.colpkg');
    expect(text).toContain('.apkg');
    expect(text).toContain('tab-separated');
    // Shutdown handling is stated from the architecture only: the local
    // copy survives and export needs no sync service. No notice period
    // or guarantee the operator has not made.
    expect(text).toContain('If the hosted sync ever ends');
    expect(text).toContain('would not delete your collection');
    expect(text).toContain('no hosted-service guarantee');
    expect(text).not.toMatch(/\b\d+\s*(days?|weeks?|months?)('|\s+of)?\s+notice\b/i);
    expect(text).not.toMatch(/guarantee[ds]?\s+(uptime|availability|notice)/i);
  });

  it('is linked from the sign-in screen', async () => {
    mount(h(AuthScreen, null));
    await tick();
    const link = root.querySelector('a[href="#/trust"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('where your data lives');
  });

  it('stays reachable signed out: the App gate exempts only the trust route', () => {
    const app = readFileSync(join(process.cwd(), 'src/ui/App.tsx'), 'utf8');
    expect(app).toContain("case 'trust':");
    expect(app).toContain("!inCollection && head !== 'trust'");
  });

  it('is linked from Settings and offers the export path in a collection', async () => {
    await session.continueLocally();
    mount(h(SettingsScreen, { onShowTutorial: () => {} }));
    await tick();
    await tick();
    const link = root.querySelector('a[href="#/trust"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('Who runs this and where your data lives');

    render(null, root);
    render(h(TrustScreen, null), root);
    await tick();
    const exportLink = root.querySelector('a[href="#/import"]');
    expect(exportLink).not.toBeNull();
    expect(exportLink?.textContent).toContain('Export everything');
  });
});
