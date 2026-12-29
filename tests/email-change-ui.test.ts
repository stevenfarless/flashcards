/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { AccountGroup, ChangeEmailDialog } from '../src/ui/Settings';
import { session, type SessionSnapshot } from '../src/ui/session';

// #278: Settings → Account offers Change email to password-provider
// accounts, explains itself to Google-only accounts instead of
// offering a flow Google owns, and the dialog validates in place,
// reports failures in place, and describes success as the pending
// verification it is — the old address stays until the link in the
// verification email is opened, and the wording stays conditional
// because enumeration protection can mean no email was sent at all.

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

async function fillAndSubmit(next: string, current: string) {
  const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
  expect(inputs).toHaveLength(2);
  setInput(inputs[0], next);
  setInput(inputs[1], current);
  await tick();
  root.querySelector('.sheet form')!.dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
  await tick();
}

function renderDialog(onClose: () => void = () => {}) {
  render(h(ChangeEmailDialog, { currentEmail: 'a@example.com', onClose }), root);
}

describe('Settings account group (#278)', () => {
  it('offers Change email to a password account and opens the dialog', async () => {
    signInAs(['password']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Signed in as a@example.com');
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change email'),
    );
    expect(row).toBeTruthy();
    row!.click();
    await tick();
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    expect(inputs.map((i) => i.type)).toEqual(['email', 'password']);
    expect(inputs.map((i) => i.autocomplete)).toEqual(['email', 'current-password']);
    expect(root.textContent).toContain('New email');
    expect(root.textContent).toContain('Current password');
    // The pending-verification nature is stated before anything is sent.
    expect(root.textContent).toContain('changes only when you open it');
    expect(root.textContent).toContain('signing in with a@example.com');
  });

  it('explains instead of offering the flow to a Google-only account', async () => {
    signInAs(['google.com']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Change email');
    expect(root.textContent).toContain('managed by Google');
    expect(root.textContent).toContain('Change it in your Google account');
    // The explanation is a static row, not a button into the dialog.
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change email'),
    );
    expect(row).toBeUndefined();
    expect(root.querySelector('.sheet')).toBeNull();
  });

  it('still offers it to an account with both Google and password providers', async () => {
    signInAs(['google.com', 'password']);
    render(h(AccountGroup, null), root);
    await tick();
    const row = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Change email'),
    );
    expect(row).toBeTruthy();
    expect(root.textContent).not.toContain('managed by Google');
  });
});

describe('ChangeEmailDialog (#278)', () => {
  it('validates the new address, sameness, and current password before calling the session', async () => {
    const change = vi.spyOn(session, 'changeEmail').mockResolvedValue(undefined);
    renderDialog();
    await tick();

    await fillAndSubmit('not-an-email', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Enter a valid email address.',
    );

    await fillAndSubmit('A@Example.com', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'That is already your account email address.',
    );

    await fillAndSubmit('new@example.com', '');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Enter your current password.',
    );

    expect(change).not.toHaveBeenCalled();
  });

  it('reports a wrong current password in place and keeps the dialog open', async () => {
    vi.spyOn(session, 'changeEmail').mockRejectedValue(
      Object.assign(new Error('wrong password'), { code: 'auth/invalid-credential' }),
    );
    const onClose = vi.fn();
    renderDialog(onClose);
    await tick();

    await fillAndSubmit('new@example.com', 'wrong-password');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Current password is wrong. No verification email was sent and your email was not changed.',
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(buttonByText('Send verification email')?.disabled).toBe(false);
  });

  it('reports an address already in use without telling a signed-in user to sign in', async () => {
    vi.spyOn(session, 'changeEmail').mockRejectedValue(
      Object.assign(new Error('email in use'), { code: 'auth/email-already-in-use' }),
    );
    renderDialog();
    await tick();

    await fillAndSubmit('taken@example.com', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'That email address is already used by another account. Your email was not changed.',
    );
  });

  it('reports requires-recent-login and invalid-email in plain language', async () => {
    const change = vi
      .spyOn(session, 'changeEmail')
      .mockRejectedValueOnce(
        Object.assign(new Error('requires recent login'), {
          code: 'auth/requires-recent-login',
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('invalid email'), { code: 'auth/invalid-email' }),
      );
    renderDialog();
    await tick();

    await fillAndSubmit('new@example.com', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'For security, sign in again, then try again.',
    );

    await fillAndSubmit('new@example.com', 'secret1');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'That email address does not look valid.',
    );
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('on success describes the pending verification conditionally, then Done closes', async () => {
    const change = vi.spyOn(session, 'changeEmail').mockResolvedValue(undefined);
    const onClose = vi.fn();
    renderDialog(onClose);
    await tick();

    await fillAndSubmit('  new@example.com ', 'secret1');
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith('secret1', 'new@example.com');
    // Not closed yet, and not claimed as changed: the old address
    // stands until the verification link is opened, and the email
    // itself is conditional (enumeration protection may have sent
    // nothing because the address belongs to another account).
    expect(onClose).not.toHaveBeenCalled();
    const status = root.querySelector('[role="status"]')?.textContent ?? '';
    expect(status).toContain('If new@example.com can be used for this account');
    expect(status).toContain('Open the link in it to finish the change');
    expect(status).toContain('your account email stays a@example.com');
    expect(status).toContain('may already belong to another account');
    expect(root.querySelector('.sheet form')).toBeNull();

    buttonByText('Done')!.click();
    await tick();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cancel closes without calling the session', async () => {
    const change = vi.spyOn(session, 'changeEmail').mockResolvedValue(undefined);
    const onClose = vi.fn();
    renderDialog(onClose);
    await tick();
    buttonByText('Cancel')!.click();
    await tick();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(change).not.toHaveBeenCalled();
  });
});
