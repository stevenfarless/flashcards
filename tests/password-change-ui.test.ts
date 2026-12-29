/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { AccountGroup, ChangePasswordDialog } from '../src/ui/Settings';
import { session, type SessionSnapshot } from '../src/ui/session';
import { useToast } from '../src/ui/state';

// #277: Settings → Account offers Change password to password-provider
// accounts, explains itself to Google-only accounts instead of
// offering a flow that would add a password (#280), and the dialog
// validates current/new/confirm in place before calling the session.

// Preact schedules effects on requestAnimationFrame; a plain microtask tick
// is not enough for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

let root: HTMLElement;
const originalSnapshot = session.snapshot;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  // Restore the app-wide session snapshot the account-group tests
  // replaced, so no signed-in state leaks into other tests.
  (session as unknown as { current: SessionSnapshot }).current = originalSnapshot;
  vi.restoreAllMocks();
});

function ToastProbe() {
  const [toastState] = useToast();
  return h('div', { class: 'toast-probe' }, toastState?.msg ?? '');
}

/** Puts the app-wide session into a signed-in state for AccountGroup. */
function signInAs(providers: string[]) {
  (session as unknown as { current: SessionSnapshot }).current = {
    ...originalSnapshot,
    status: 'signed-in',
    user: { uid: 'uid-a', email: 'a@example.com', providers },
    authError: null,
    pendingDeletion: null,
    deletionNotice: null,
  };
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
}

async function fillAndSubmit(current: string, next: string, confirmNext: string) {
  const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
  expect(inputs).toHaveLength(3);
  setInput(inputs[0], current);
  setInput(inputs[1], next);
  setInput(inputs[2], confirmNext);
  await tick();
  root.querySelector('.sheet form')!.dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
  await tick();
}

describe('Settings account group (#277)', () => {
  it('offers Change password to a password account and opens the dialog', async () => {
    signInAs(['password']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Signed in as a@example.com');
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change password'),
    );
    expect(row).toBeTruthy();
    row!.click();
    await tick();
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    expect(inputs.map((i) => i.type)).toEqual(['password', 'password', 'password']);
    expect(inputs.map((i) => i.autocomplete)).toEqual([
      'current-password',
      'new-password',
      'new-password',
    ]);
    expect(root.textContent).toContain('Current password');
    expect(root.textContent).toContain('Confirm new password');
    expect(root.textContent).toContain('stay signed in on this device');
  });

  it('explains instead of offering the flow to a Google-only account', async () => {
    signInAs(['google.com']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Change password');
    expect(root.textContent).toContain('You sign in with Google');
    expect(root.textContent).toContain('Manage your password in your Google account');
    // The explanation is a static row, not a button into the dialog.
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change password'),
    );
    expect(row).toBeUndefined();
    expect(root.querySelector('.sheet')).toBeNull();
  });

  it('still offers it to an account with both Google and password providers', async () => {
    signInAs(['google.com', 'password']);
    render(h(AccountGroup, null), root);
    await tick();
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change password'),
    );
    expect(row).toBeTruthy();
    expect(root.textContent).not.toContain('You sign in with Google');
  });
});

describe('ChangePasswordDialog (#277)', () => {
  it('validates current, strength, confirmation, and sameness before calling the session', async () => {
    const change = vi.spyOn(session, 'changePassword').mockResolvedValue(undefined);
    render(h(ChangePasswordDialog, { onClose: () => {} }), root);
    await tick();

    await fillAndSubmit('', 'new-secret', 'new-secret');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter your current password.');

    await fillAndSubmit('secret1', '12345', '12345');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Password must be at least 6 characters.',
    );

    await fillAndSubmit('secret1', 'new-secret', 'other-secret');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'The new passwords do not match.',
    );

    await fillAndSubmit('secret1', 'secret1', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Choose a new password that is different from your current one.',
    );

    expect(change).not.toHaveBeenCalled();
  });

  it('reports a wrong current password in place and keeps the dialog open', async () => {
    vi.spyOn(session, 'changePassword').mockRejectedValue(
      Object.assign(new Error('wrong password'), { code: 'auth/invalid-credential' }),
    );
    const onClose = vi.fn();
    render(h(ChangePasswordDialog, { onClose }), root);
    await tick();

    await fillAndSubmit('wrong-password', 'new-secret', 'new-secret');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Current password is wrong. Your password was not changed.',
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(buttonByText('Change password')?.disabled).toBe(false);
  });

  it('reports requires-recent-login in plain language', async () => {
    vi.spyOn(session, 'changePassword').mockRejectedValue(
      Object.assign(new Error('requires recent login'), { code: 'auth/requires-recent-login' }),
    );
    render(h(ChangePasswordDialog, { onClose: () => {} }), root);
    await tick();

    await fillAndSubmit('secret1', 'new-secret', 'new-secret');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'For security, sign in again, then try again.',
    );
  });

  it('on success calls the session once, closes, and confirms with a toast', async () => {
    const change = vi.spyOn(session, 'changePassword').mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(h('div', null, h(ChangePasswordDialog, { onClose }), h(ToastProbe, null)), root);
    await tick();

    await fillAndSubmit('secret1', 'new-secret', 'new-secret');
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith('secret1', 'new-secret');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.toast-probe')?.textContent).toBe('Password changed');
  });

  it('cancel closes without calling the session', async () => {
    const change = vi.spyOn(session, 'changePassword').mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(h(ChangePasswordDialog, { onClose }), root);
    await tick();
    buttonByText('Cancel')!.click();
    await tick();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(change).not.toHaveBeenCalled();
  });
});
