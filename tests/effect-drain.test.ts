/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { drainPassiveEffects } from './setup';

// Regression tests for issue #201: a passive effect left pending at
// the end of a component test file fired after jsdom teardown and
// failed CI with an unhandled "window is not defined" from
// preact/hooks. tests/setup.ts drains pending flushes in afterAll;
// these tests pin that the drain actually runs the effects (rather
// than merely waiting) while window still exists.
describe('drainPassiveEffects (issue #201)', () => {
  it('flushes a pending passive effect that touches window', async () => {
    let ran = false;
    function Probe() {
      useEffect(() => {
        window.addEventListener('scroll', () => {});
        ran = true;
      }, []);
      return h('div', null, 'probe');
    }
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(h(Probe, null), root);
    // Passive effects are scheduled, not run during render.
    expect(ran).toBe(false);

    await drainPassiveEffects();
    expect(ran).toBe(true);

    render(null, root);
    root.remove();
  });

  it('flushes a second effect cycle scheduled by the first', async () => {
    const seen: string[] = [];
    function Chain() {
      const [step, setStep] = useState(0);
      useEffect(() => {
        seen.push(`effect ${step}`);
        if (step === 0) setStep(1);
      }, [step]);
      return h('div', null, String(step));
    }
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(h(Chain, null), root);

    await drainPassiveEffects();
    expect(seen).toEqual(['effect 0', 'effect 1']);
    expect(root.textContent).toBe('1');

    render(null, root);
    root.remove();
  });
});
