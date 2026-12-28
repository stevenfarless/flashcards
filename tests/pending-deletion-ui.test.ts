/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DeletionNoticeDialog, PendingDeletionPrompt } from '../src/ui/App';
import { useToast } from '../src/ui/state';

// #252: the return from Google must ask before deleting anything, on
// phone and desktop alike (the shared Sheet layout), and cancelling
// must be as easy as confirming.

const tick = () => new Promise<void>((r) => setTimeout(r, 50));
let root: HTMLElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

function ToastProbe() {
  const [toastState] = useToast();
  return h('div', { class: 'toast-probe' }, toastState?.msg ?? '');
}

function clickButton(text: string) {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  expect(button, `button "${text}"`).toBeTruthy();
  button!.click();
}

describe('pending deletion confirmation (#252)', () => {
  it('states nothing has been deleted yet and offers cancel and delete', async () => {
    render(h('div', null, h(PendingDeletionPrompt, { email: 'g@example.com' }), h(ToastProbe, null)), root);
    await tick();
    expect(root.textContent).toContain('Finish deleting your account?');
    expect(root.textContent).toContain('Nothing has been deleted yet.');
    expect(root.textContent).toContain('g@example.com');
    expect(root.textContent).toContain('cannot be undone');
    const labels = [...root.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(labels).toContain('Cancel');
    expect(labels).toContain('Delete account');
  });

  it('cancelling reports that nothing was deleted', async () => {
    render(h('div', null, h(PendingDeletionPrompt, { email: null }), h(ToastProbe, null)), root);
    await tick();
    clickButton('Cancel');
    await tick();
    expect(root.querySelector('.toast-probe')?.textContent).toContain(
      'Account deletion cancelled. Nothing was deleted.',
    );
  });

  it('the not-completed notice shows its message with a dismiss button', async () => {
    render(
      h(DeletionNoticeDialog, {
        message: 'Your account was not deleted: Google confirmation was not completed. Nothing was deleted.',
      }),
      root,
    );
    await tick();
    expect(root.textContent).toContain('Deletion not completed');
    expect(root.textContent).toContain('Nothing was deleted.');
    const labels = [...root.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(labels).toContain('OK');
  });
});
