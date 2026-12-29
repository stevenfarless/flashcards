/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { AccountGroup, ChangePasswordDialog } from '../src/ui/Settings';
import { session, type SessionSnapshot } from '../src/ui/session';

// #279: sign-out is this-device-only and the Firebase client cannot
// revoke other devices' sessions without a backend. Settings must say
// so plainly, point password accounts at the password-change path, and
// never offer a "sign out everywhere" control it cannot honour.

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

function setSnapshot(snapshot: Partial<SessionSnapshot>) {
  (session as unknown as { current: SessionSnapshot }).current = {
    ...originalSnapshot,
    authError: null,
    pendingDeletion: null,
    deletionNotice: null,
    ...snapshot,
  };
}

function signInAs(providers: string[]) {
  setSnapshot({
    status: 'signed-in',
    user: { uid: 'uid-a', email: 'a@example.com', providers },
  });
}

function rowByTitle(title: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('.set-row')].find((row) =>
    row.querySelector('.set-text .t')?.textContent?.trim() === title,
  );
}

describe('Settings sign-out scope (#279)', () => {
  it('tells a password account sign-out is this device only and names the other-device path', async () => {
    signInAs(['password']);
    render(h(AccountGroup, null), root);
    await tick();

    expect(rowByTitle('Sign out')?.textContent).toContain(
      'This device only. To sign out other devices, change your password above.',
    );
    expect(rowByTitle('Change password')?.textContent).toContain(
      'You stay signed in here. Other devices will need the new password when their session refreshes.',
    );
    expect(root.textContent).not.toContain('Sign out everywhere');
  });

  it('tells a Google-only account there is no in-app way to sign out other devices', async () => {
    signInAs(['google.com']);
    render(h(AccountGroup, null), root);
    await tick();

    expect(rowByTitle('Sign out')?.textContent).toContain(
      'This device only. Other devices stay signed in; sign out on each one to remove it.',
    );
    expect(root.textContent).not.toContain('change your password above');
    expect(root.textContent).not.toContain('Sign out everywhere');
  });

  it('gives an account with both providers the password path', async () => {
    signInAs(['google.com', 'password']);
    render(h(AccountGroup, null), root);
    await tick();

    expect(rowByTitle('Sign out')?.textContent).toContain(
      'To sign out other devices, change your password above.',
    );
  });

  it('does not promise a password path when providers are unknown', async () => {
    signInAs([]);
    render(h(AccountGroup, null), root);
    await tick();

    expect(rowByTitle('Sign out')?.textContent).toContain(
      'This device only. Other devices stay signed in; sign out on each one to remove it.',
    );
    expect(rowByTitle('Change password')).toBeUndefined();
  });

  it('shows no sign-out row to a guest using the app without an account', async () => {
    setSnapshot({ status: 'local', user: null });
    render(h(AccountGroup, null), root);
    await tick();

    expect(root.textContent).toContain('Not signed in');
    expect(rowByTitle('Sign out')).toBeUndefined();
    expect(root.textContent).not.toContain('This device only');
  });

  it('sign-out still calls the session once from the explained row', async () => {
    const signOut = vi.spyOn(session, 'signOut').mockResolvedValue(undefined);
    signInAs(['password']);
    render(h(AccountGroup, null), root);
    await tick();

    rowByTitle('Sign out')?.click();
    await tick();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('the password dialog does not promise instant sign-out elsewhere', async () => {
    render(h(ChangePasswordDialog, { onClose: () => {} }), root);
    await tick();

    expect(root.textContent).toContain('stay signed in on this device');
    expect(root.textContent).toContain('Other devices are not signed out instantly');
    expect(root.textContent).toContain(
      'they will need to sign in again with the new password when their session next refreshes',
    );
  });
});
