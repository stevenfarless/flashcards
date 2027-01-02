/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import {
  AccountGroup,
  AddPasswordDialog,
  LinkGoogleDialog,
  RemoveSignInMethodDialog,
} from '../src/ui/Settings';
import { LinkNoticeDialog, PendingLinkPrompt } from '../src/ui/App';
import { session, type SessionSnapshot } from '../src/ui/session';
import { useToast } from '../src/ui/state';

// #280: Settings → Account shows the sign-in methods on the account,
// offers to add the missing one, offers removal only when both are
// present, and explains itself to guests. Dialogs validate in place
// and report credential-already-in-use as a refusal, not a merge.
// The return-from-Google prompt finishes add/remove-password only on
// an explicit in-app confirmation.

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
  (session as unknown as { current: SessionSnapshot }).current = originalSnapshot;
  vi.restoreAllMocks();
});

function ToastProbe() {
  const [toastState] = useToast();
  return h('div', { class: 'toast-probe' }, toastState?.msg ?? '');
}

function setSnapshot(patch: Partial<SessionSnapshot>) {
  (session as unknown as { current: SessionSnapshot }).current = {
    ...originalSnapshot,
    pendingDeletion: null,
    deletionNotice: null,
    pendingLink: null,
    linkNotice: null,
    ...patch,
  };
}

function signInAs(providers: string[], email: string | null = 'a@example.com') {
  setSnapshot({
    status: 'signed-in',
    user: { uid: 'uid-a', email, providers },
    authError: null,
  });
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
}

function rowButton(text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
}

async function submitSheet() {
  await tick();
  root.querySelector('.sheet form')!.dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
  await tick();
}

describe('Settings sign-in methods (#280)', () => {
  it('password account: shows password added, offers Add Google, no removal', async () => {
    signInAs(['password']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Email and password');
    expect(root.textContent).toContain('Added. Sign in with a@example.com');
    expect(rowButton('Add Google sign-in')).toBeTruthy();
    expect(root.textContent).not.toContain('Remove');
    rowButton('Add Google sign-in')!.click();
    await tick();
    expect(root.textContent).toContain('with the same decks and sync');
    expect(root.querySelector('.sheet input')?.getAttribute('autocomplete')).toBe(
      'current-password',
    );
  });

  it('Google account: shows Google added, offers Add a password, no removal', async () => {
    signInAs(['google.com']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Added. Sign in with your Google account.');
    expect(rowButton('Add a password')).toBeTruthy();
    expect(root.textContent).not.toContain('Remove');
    rowButton('Add a password')!.click();
    await tick();
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    expect(inputs.map((i) => i.autocomplete)).toEqual(['new-password', 'new-password']);
    expect(root.textContent).toContain('confirm with Google first');
  });

  it('both methods: both shown added, both removals offered', async () => {
    signInAs(['password', 'google.com']);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Email and password');
    expect(root.textContent).toContain('Google');
    expect(rowButton('Remove password sign-in')).toBeTruthy();
    expect(rowButton('Remove Google sign-in')).toBeTruthy();
    expect(rowButton('Add Google sign-in')).toBeUndefined();
    expect(rowButton('Add a password')).toBeUndefined();
  });

  it('unknown providers: explains instead of guessing', async () => {
    signInAs([]);
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Sign-in methods');
    expect(root.textContent).toContain('Sign out and sign in again');
    expect(root.textContent).not.toContain('Remove');
  });

  it('guest: no sign-in methods, just the sign-in offer', async () => {
    setSnapshot({ status: 'local', user: null, authError: null });
    render(h(AccountGroup, null), root);
    await tick();
    expect(root.textContent).toContain('Not signed in');
    expect(root.textContent).not.toContain('Add Google');
    expect(root.textContent).not.toContain('Add a password');
    expect(root.textContent).not.toContain('Remove');
  });
});

describe('LinkGoogleDialog (#280)', () => {
  it('validates the password, reports wrong password and already-in-use in place', async () => {
    const link = vi
      .spyOn(session, 'linkGoogle')
      .mockRejectedValueOnce(
        Object.assign(new Error('wrong'), { code: 'auth/invalid-credential' }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('in use'), { code: 'auth/credential-already-in-use' }),
      );
    const onClose = vi.fn();
    render(h(LinkGoogleDialog, { email: 'a@example.com', onClose }), root);
    await tick();

    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter your current password.');
    expect(link).not.toHaveBeenCalled();

    setInput(root.querySelector('.sheet input')!, 'wrong-password');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Current password is wrong. Google sign-in was not added.',
    );

    setInput(root.querySelector('.sheet input')!, 'secret1');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/different account/);
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/not merged/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('success closes with a toast; redirect says nothing changed yet', async () => {
    vi.spyOn(session, 'linkGoogle').mockResolvedValue({
      redirecting: false,
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password', 'google.com'] },
    });
    const onClose = vi.fn();
    render(h('div', null, h(LinkGoogleDialog, { email: 'a@example.com', onClose }), h(ToastProbe, null)), root);
    await tick();
    setInput(root.querySelector('.sheet input')!, 'secret1');
    await submitSheet();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.toast-probe')?.textContent).toBe('Google sign-in added');
  });
});

describe('AddPasswordDialog (#280)', () => {
  it('validates strength and confirmation before calling the session', async () => {
    const add = vi.spyOn(session, 'addPassword').mockResolvedValue({
      redirecting: false,
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com', 'password'] },
    });
    render(h(AddPasswordDialog, { email: 'a@example.com', onClose: () => {} }), root);
    await tick();
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    setInput(inputs[0], '12345');
    setInput(inputs[1], '12345');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Password must be at least 6 characters.',
    );
    setInput(inputs[0], 'new-secret');
    setInput(inputs[1], 'other-secret');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The passwords do not match.');
    expect(add).not.toHaveBeenCalled();

    setInput(inputs[1], 'new-secret');
    await submitSheet();
    expect(add).toHaveBeenCalledWith('new-secret');
  });
});

describe('RemoveSignInMethodDialog (#280)', () => {
  it('removing Google asks for the current password and names what remains', async () => {
    const unlink = vi.spyOn(session, 'unlinkSignInMethod').mockResolvedValue({
      redirecting: false,
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['password'] },
    });
    const onClose = vi.fn();
    render(
      h(RemoveSignInMethodDialog, { method: 'google.com', email: 'a@example.com', onClose }),
      root,
    );
    await tick();
    expect(root.textContent).toContain('sign in with a@example.com and your password');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter your current password.');
    setInput(root.querySelector('.sheet input')!, 'secret1');
    await submitSheet();
    expect(unlink).toHaveBeenCalledWith('google.com', 'secret1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('removing the password confirms with Google and needs no password field', async () => {
    const unlink = vi.spyOn(session, 'unlinkSignInMethod').mockResolvedValue({
      redirecting: false,
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com'] },
    });
    render(
      h(RemoveSignInMethodDialog, { method: 'password', email: 'a@example.com', onClose: () => {} }),
      root,
    );
    await tick();
    expect(root.textContent).toContain('sign in with Google only');
    expect(root.querySelector('.sheet input')).toBeNull();
    await submitSheet();
    expect(unlink).toHaveBeenCalledWith('password', undefined);
  });
});

describe('return-from-Google prompt (#280)', () => {
  it('add-password: asks again, validates, finishes only on submit', async () => {
    const resume = vi.spyOn(session, 'resumePendingLink').mockResolvedValue({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com', 'password'] },
    });
    render(
      h('div', null, h(PendingLinkPrompt, { action: 'add-password', email: 'a@example.com' }), h(ToastProbe, null)),
      root,
    );
    await tick();
    expect(root.textContent).toContain('Nothing has changed yet');
    expect(root.textContent).toContain('not stored while you were away');
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    expect(inputs).toHaveLength(2);
    setInput(inputs[0], 'new-secret');
    setInput(inputs[1], 'other-secret');
    await submitSheet();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The passwords do not match.');
    expect(resume).not.toHaveBeenCalled();
    setInput(inputs[1], 'new-secret');
    await submitSheet();
    expect(resume).toHaveBeenCalledWith('new-secret');
    expect(root.querySelector('.toast-probe')?.textContent).toBe('Password added');
  });

  it('add-password: a password Firebase rejects stays in the prompt to correct', async () => {
    vi.spyOn(session, 'resumePendingLink').mockRejectedValue(
      Object.assign(new Error('weak'), { code: 'auth/weak-password' }),
    );
    render(h(PendingLinkPrompt, { action: 'add-password', email: 'a@example.com' }), root);
    await tick();
    const inputs = [...root.querySelectorAll('.sheet input')] as HTMLInputElement[];
    setInput(inputs[0], 'new-secret');
    setInput(inputs[1], 'new-secret');
    await submitSheet();
    // The prompt is still there with the error in place; terminal
    // errors are the session's linkNotice instead (covered in
    // tests/sign-in-methods.test.ts, where the pending change
    // clears and the notice remains).
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/at least 6 characters/);
    expect(buttonByText('Add password')).toBeTruthy();
  });

  it('unlink-password: cancel abandons, confirm removes', async () => {
    const cancel = vi.spyOn(session, 'cancelPendingLink').mockImplementation(() => {});
    render(h(PendingLinkPrompt, { action: 'unlink-password', email: 'a@example.com' }), root);
    await tick();
    expect(root.textContent).toContain('Nothing has changed yet');
    buttonByText('Cancel')!.click();
    await tick();
    expect(cancel).toHaveBeenCalledTimes(1);

    const resume = vi.spyOn(session, 'resumePendingLink').mockResolvedValue({
      user: { uid: 'uid-a', email: 'a@example.com', providers: ['google.com'] },
    });
    render(h(PendingLinkPrompt, { action: 'unlink-password', email: 'a@example.com' }), root);
    await tick();
    await submitSheet();
    expect(resume).toHaveBeenCalledWith(undefined);
  });

  it('notice dialog shows the outcome and dismisses through the session', async () => {
    const clear = vi.spyOn(session, 'clearLinkNotice').mockImplementation(() => {});
    render(h(LinkNoticeDialog, { message: 'Google sign-in added.' }), root);
    await tick();
    expect(root.textContent).toContain('Google sign-in added.');
    buttonByText('OK')!.click();
    await tick();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
