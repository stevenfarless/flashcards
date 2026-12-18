/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { NumberRow } from '../src/ui/components';

// Preact schedules state updates; a plain microtask tick is not enough
// for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

function mount(value: number, opts: { min?: number; max?: number; step?: number } = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const calls: number[] = [];
  const draw = (v: number) =>
    render(
      h(NumberRow, {
        label: 'Deck desired retention (%)',
        value: v,
        min: opts.min ?? 70,
        max: opts.max ?? 99,
        step: opts.step,
        onChange: (next: number) => {
          calls.push(next);
          draw(next);
        },
      }),
      container,
    );
  draw(value);
  const input = container.querySelector('input') as HTMLInputElement;
  return {
    container,
    input,
    calls,
    draw,
    cleanup: () => {
      render(null, container);
      container.remove();
    },
  };
}

async function type(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  await tick();
}

function key(input: HTMLInputElement, k: string) {
  input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: k }));
}

describe('NumberRow editing (issue #204)', () => {
  it('typing a full replacement value is not clamped or committed until blur', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      // Intermediate states while replacing 90 with 85: cleared, then
      // the first digit, which is below the minimum of 70.
      await type(input, '');
      expect(input.value).toBe('');
      await type(input, '8');
      expect(input.value).toBe('8');
      await type(input, '85');
      expect(input.value).toBe('85');
      expect(calls).toEqual([]);

      input.blur();
      await tick();
      expect(calls).toEqual([85]);
      expect(input.value).toBe('85');
    } finally {
      cleanup();
    }
  });

  it('clamps on blur, above max and below min', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      await type(input, '120');
      input.blur();
      await tick();
      expect(calls).toEqual([99]);
      expect(input.value).toBe('99');

      input.focus();
      await tick();
      await type(input, '5');
      input.blur();
      await tick();
      expect(calls).toEqual([99, 70]);
      expect(input.value).toBe('70');
    } finally {
      cleanup();
    }
  });

  it('commits on Enter exactly once', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      await type(input, '85');
      key(input, 'Enter');
      await tick();
      expect(calls).toEqual([85]);
      expect(input.value).toBe('85');
    } finally {
      cleanup();
    }
  });

  it('stepper arrows commit immediately and respect the bounds', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      key(input, 'ArrowDown');
      await tick();
      expect(calls).toEqual([89]);
      expect(input.value).toBe('89');
      key(input, 'ArrowUp');
      await tick();
      expect(calls).toEqual([89, 90]);
      expect(input.value).toBe('90');
    } finally {
      cleanup();
    }

    const atMax = mount(99);
    try {
      atMax.input.focus();
      await tick();
      key(atMax.input, 'ArrowUp');
      await tick();
      expect(atMax.calls).toEqual([]);
      expect(atMax.input.value).toBe('99');
    } finally {
      atMax.cleanup();
    }
  });

  it('native spinner steps commit immediately', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      // Spinner clicks fire input with no inputType, one step at a time.
      input.value = '91';
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await tick();
      expect(calls).toEqual([91]);
      expect(input.value).toBe('91');
    } finally {
      cleanup();
    }
  });

  it('empty or invalid text reverts on blur without committing', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      await type(input, '');
      input.blur();
      await tick();
      expect(calls).toEqual([]);
      expect(input.value).toBe('90');

      input.focus();
      await tick();
      await type(input, '1e999');
      input.blur();
      await tick();
      expect(calls).toEqual([]);
      expect(input.value).toBe('90');
    } finally {
      cleanup();
    }
  });

  it('Escape reverts without committing', async () => {
    const { input, calls, cleanup } = mount(90);
    try {
      input.focus();
      await tick();
      await type(input, '85');
      key(input, 'Escape');
      await tick();
      expect(calls).toEqual([]);
      expect(input.value).toBe('90');
    } finally {
      cleanup();
    }
  });

  it('external value changes show when not editing, not while editing', async () => {
    const { input, calls, draw, cleanup } = mount(90);
    try {
      draw(80);
      await tick();
      expect(input.value).toBe('80');

      input.focus();
      await tick();
      await type(input, '8');
      draw(75);
      await tick();
      expect(input.value).toBe('8');
      expect(calls).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('decimal steps do not accumulate float noise', async () => {
    const { input, calls, cleanup } = mount(2.5, { min: 1, max: 5, step: 0.05 });
    try {
      input.focus();
      await tick();
      key(input, 'ArrowUp');
      await tick();
      expect(calls).toEqual([2.55]);
      expect(input.value).toBe('2.55');
    } finally {
      cleanup();
    }
  });
});
