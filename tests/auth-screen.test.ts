/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { AuthScreen } from '../src/ui/Auth';
import { deviceMeta } from '../src/core/deviceMeta';
import { session } from '../src/ui/session';

// Preact schedules effects on requestAnimationFrame; a plain microtask tick
// is not enough for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

describe('AuthScreen', () => {
  it('rejects a malformed email and a short password before calling the provider', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(h(AuthScreen, null), root);
    await tick();

    const [email, password] = [...root.querySelectorAll('input')] as HTMLInputElement[];
    expect(email.type).toBe('email');
    expect(password.type).toBe('password');

    setInput(email, 'not-an-email');
    setInput(password, '123456');
    await tick();
    root.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter a valid email address.');

    setInput(email, 'a@example.com');
    setInput(password, '123');
    await tick();
    root.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Password must be at least 6 characters.');

    render(null, root);
    root.remove();
  });

  it('drops a deleted account from the previously-signed-in list without a reload (#246)', async () => {
    await deviceMeta.recordAccount('deleted-uid', 'deleted@example.com');
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(h(AuthScreen, null), root);
    await tick();
    expect(root.textContent).toContain('Previously signed in on this device');
    expect(root.textContent).toContain('deleted@example.com');

    // Account deletion removes the known-account entry after the auth
    // screen is already showing; the session snapshot change that ends
    // deletion must refresh the list in place.
    await deviceMeta.removeAccount('deleted-uid');
    await session.continueLocally();
    // The refresh is an effect plus an IndexedDB read; under full-suite
    // parallel load a fixed tick is not always enough for it to land,
    // so poll for the condition instead of guessing a delay.
    for (let i = 0; i < 60 && root.textContent?.includes('deleted@example.com'); i++) {
      await tick();
    }
    expect(root.textContent).not.toContain('deleted@example.com');
    expect(root.textContent).not.toContain('Previously signed in on this device');

    render(null, root);
    root.remove();
  });

  it('offers Forgot password on sign-in, prefills the typed email, and confirms neutrally (#276)', async () => {
    const request = vi.spyOn(session, 'requestPasswordReset').mockResolvedValue(undefined);
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      render(h(AuthScreen, null), root);
      await tick();
      const buttons = () => [...root.querySelectorAll('button')];
      const byText = (text: string) => buttons().find((b) => b.textContent?.trim() === text);

      // The affordance exists on sign-in, not on create-account.
      expect(byText('Forgot password?')).toBeTruthy();
      byText('No account yet? Create one')!.click();
      await tick();
      expect(byText('Forgot password?')).toBeUndefined();
      byText('Already have an account? Sign in')!.click();
      await tick();

      const [email] = [...root.querySelectorAll('input')] as HTMLInputElement[];
      setInput(email, 'a@example.com');
      await tick();
      byText('Forgot password?')!.click();
      await tick();

      // Reset mode: email prefilled, password field gone, Google users
      // pointed at the Google button, no Google button of its own.
      const inputs = [...root.querySelectorAll('input')] as HTMLInputElement[];
      expect(inputs).toHaveLength(1);
      expect(inputs[0].value).toBe('a@example.com');
      expect(root.textContent).toContain('Reset password');
      expect(root.textContent).toContain('Continue with Google');
      expect(byText('Continue with Google')).toBeUndefined();
      expect(byText('Send reset email')).toBeTruthy();

      root.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('a@example.com');
      const status = root.querySelector('[role="status"]');
      expect(status?.textContent).toContain('If an account exists for a@example.com');
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(byText('Send again')).toBeTruthy();

      // Editing the address clears the stale confirmation.
      setInput(inputs[0], 'b@example.com');
      await tick();
      expect(root.querySelector('[role="status"]')).toBeNull();
      expect(byText('Send reset email')).toBeTruthy();

      // Back to sign in restores the password field and the affordance.
      byText('Back to sign in')!.click();
      await tick();
      expect([...root.querySelectorAll('input')]).toHaveLength(2);
      expect(byText('Forgot password?')).toBeTruthy();
    } finally {
      request.mockRestore();
      render(null, root);
      root.remove();
    }
  });

  it('validates the reset email and surfaces send failures without a confirmation (#276)', async () => {
    const request = vi
      .spyOn(session, 'requestPasswordReset')
      .mockRejectedValue(Object.assign(new Error('offline'), { code: 'auth/network-request-failed' }));
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      render(h(AuthScreen, null), root);
      await tick();
      const byText = (text: string) =>
        [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
      byText('Forgot password?')!.click();
      await tick();

      const [email] = [...root.querySelectorAll('input')] as HTMLInputElement[];
      setInput(email, 'not-an-email');
      await tick();
      root.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
      expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter a valid email address.');
      expect(request).not.toHaveBeenCalled();

      setInput(email, 'a@example.com');
      await tick();
      root.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
      expect(request).toHaveBeenCalledTimes(1);
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(
        'Network error. Check your connection and try again.',
      );
      expect(root.querySelector('[role="status"]')).toBeNull();
      // Still in reset mode, able to retry.
      expect(byText('Send reset email')).toBeTruthy();
      expect(byText('Back to sign in')).toBeTruthy();
    } finally {
      request.mockRestore();
      render(null, root);
      root.remove();
    }
  });

  it('moves focus to the email field on every mode switch instead of dropping it to the body (#288)', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      render(h(AuthScreen, null), root);
      await tick();
      const byText = (text: string) =>
        [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
      const email = () => root.querySelector('input[type="email"]') as HTMLInputElement;
      // Mounting the screen does not steal focus.
      expect(document.activeElement).not.toBe(email());

      // Each switch is driven the way a keyboard user drives it: the
      // button holds focus when it is activated, and in the reset
      // switches that button unmounts, which used to drop focus to
      // the body.
      for (const [button, submitLabel] of [
        ['Forgot password?', 'Send reset email'],
        ['Back to sign in', 'Sign in'],
        ['No account yet? Create one', 'Create account'],
        ['Already have an account? Sign in', 'Sign in'],
      ] as const) {
        const trigger = byText(button)!;
        trigger.focus();
        expect(document.activeElement).toBe(trigger);
        trigger.click();
        await tick();
        expect(byText(submitLabel)).toBeTruthy();
        expect(document.activeElement).toBe(email());
      }
    } finally {
      render(null, root);
      root.remove();
    }
  });

  it('makes Get started the primary action and sign-in the opt-in below it (#352)', async () => {
    const continueLocally = vi.spyOn(session, 'continueLocally').mockResolvedValue(undefined);
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      render(h(AuthScreen, null), root);
      await tick();
      const buttons = [...root.querySelectorAll('button')];
      const byText = (text: string) => buttons.find((b) => b.textContent?.trim() === text);
      const getStarted = byText('Get started')!;
      const signIn = byText('Sign in')!;
      expect(getStarted).toBeTruthy();
      // The guest path is the one primary-styled button, ahead of the
      // sign-in form in reading order; the sign-in submit is secondary.
      expect(getStarted.className).toContain('primary-btn');
      expect(signIn.className).not.toContain('primary');
      expect(
        getStarted.compareDocumentPosition(root.querySelector('input[type="email"]')!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(byText('Continue without an account')).toBeUndefined();
      // Sign-in stays findable with its benefit stated, and the trust
      // link is on the first screen, not buried under the form.
      expect(root.textContent).toContain('Sign in to sync');
      expect(root.textContent).toContain('syncs decks, cards, and review history');
      const trust = root.querySelector('a[href="#/trust"]')!;
      expect(trust).toBeTruthy();
      expect(
        trust.compareDocumentPosition(root.querySelector('form')!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      getStarted.click();
      await tick();
      expect(continueLocally).toHaveBeenCalledTimes(1);
    } finally {
      continueLocally.mockRestore();
      render(null, root);
      root.remove();
    }
  });

  it('discloses at sign-in that images and audio do not sync (#327)', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(h(AuthScreen, null), root);
    await tick();
    expect(root.textContent).toContain('Images, audio and fonts do not sync');
    expect(root.textContent).toContain('They stay on the importing device');
    expect(root.textContent).toContain('export the deck');
    render(null, root);
    root.remove();
  });
});
