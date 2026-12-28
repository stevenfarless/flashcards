import { useEffect, useState } from 'preact/hooks';
import { col, session, syncClient } from './session';
import { toast } from './state';
import { AuthRequiredError, loadServerContent, serverIdentity, type SyncStatus } from '../sync/client';

/**
 * The current account's sync client. A live binding owned by the account
 * session (src/ui/session.ts): every sign-in/out replaces it, and the old
 * client's in-flight runs are stopped before the swap.
 */
export { syncClient };

export function useSyncStatus(): SyncStatus {
  const [s, set] = useState(syncClient.status);
  useEffect(() => {
    let off = syncClient.onChange(() => set(syncClient.status));
    const offSession = session.onChange(() => {
      off();
      off = syncClient.onChange(() => set(syncClient.status));
      set(syncClient.status);
    });
    return () => {
      off();
      offSession();
    };
  }, []);
  return s;
}

let started = false;
/**
 * Generation counter for startServerSync (issue #34 follow-up to the #106
 * re-review). `started` alone cannot close the stop-start-stop race: a
 * start whose serverIdentity() round-trip is still in flight, followed by
 * a stop and a second start, would see `started === true` (set by the
 * second start) after its own await and register a second set of timers
 * and listeners against the new session — leaking a 60s interval plus
 * duplicate listeners. Every start claims a fresh generation before the
 * await and validates it after; a stop bumps the generation, so a
 * superseded start returns without registering anything.
 */
let syncGeneration = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let offCol: (() => void) | undefined;
let pushScheduler: PushScheduler | undefined;

/**
 * How soon a local change is pushed (#245). The old schedule was a
 * 4-second trailing debounce reset by every collection change, with
 * no upper bound: steady activity (studying, editing) could defer a
 * push indefinitely until the 60-second interval rescued it, and a
 * deck created and the app closed inside that window never left the
 * device. Now: a short trailing debounce so a burst of edits (one
 * answer touches card, revlog, and event) coalesces into one push,
 * capped by a max wait from the first waiting change, so a push is
 * always attempted within PUSH_MAX_WAIT_MS of the first change.
 */
export const PUSH_DEBOUNCE_MS = 800;
export const PUSH_MAX_WAIT_MS = 4000;

export interface PushScheduler {
  /** A local change is waiting: schedule (or keep) the push. */
  noteChange(): void;
  /** Push now if anything is waiting (page hiding, going offline). */
  flush(): void;
  cancel(): void;
}

export function createPushScheduler(
  push: () => void,
  opts: { debounceMs?: number; maxWaitMs?: number; now?: () => number } = {},
): PushScheduler {
  const debounceMs = opts.debounceMs ?? PUSH_DEBOUNCE_MS;
  const maxWaitMs = opts.maxWaitMs ?? PUSH_MAX_WAIT_MS;
  const now = opts.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstWaitingAt: number | null = null;
  const fire = () => {
    timer = undefined;
    firstWaitingAt = null;
    push();
  };
  return {
    noteChange() {
      const t = now();
      if (firstWaitingAt === null) firstWaitingAt = t;
      const wait = Math.min(debounceMs, Math.max(0, firstWaitingAt + maxWaitMs - t));
      clearTimeout(timer);
      timer = setTimeout(fire, wait);
    },
    flush() {
      if (timer === undefined) return;
      clearTimeout(timer);
      fire();
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      firstWaitingAt = null;
    },
  };
}

const onOnline = () => void syncClient.sync();
const onVisibility = () => {
  if (document.visibilityState === 'visible') {
    void syncClient.sync();
  } else {
    // Hiding is the last reliable chance to push before the OS may
    // freeze or kill the page (#245): attempt the waiting push now
    // instead of leaving it to a debounce timer that may never fire.
    // Best effort — the outbox is durable, so anything that does not
    // land still syncs on the next launch.
    pushScheduler?.flush();
  }
};
const onPageHide = () => pushScheduler?.flush();

/**
 * Connects the sync timers and listeners for the current session: the
 * Worker API when the app is served by it (pull state, load D1 content,
 * keep syncing), or the Firestore transport when the account syncs through
 * Firestore (issue #34). The identity lookup is injectable for tests; the
 * production call uses serverIdentity().
 */
export async function startServerSync(
  identity: () => Promise<{ email: string } | null> = serverIdentity,
) {
  if (started) return;
  // Claim the guard (and a fresh generation) before the await: two rapid
  // session changes would otherwise both pass it and register the
  // timers/listeners twice.
  started = true;
  const generation = ++syncGeneration;
  let me: { email: string } | null;
  try {
    me = await identity();
  } catch (e) {
    if (e instanceof AuthRequiredError) syncClient.status = { state: 'auth', message: e.message };
    started = false;
    return;
  }
  // A stop — or a second start — that landed while the identity check was
  // in flight wins: this start is superseded and registers nothing.
  if (generation !== syncGeneration || !started) return;
  const firestore = syncClient.kind === 'firestore';
  if (!me && !firestore) {
    started = false;
    return; // static hosting or `vite dev`: local-only mode
  }
  // Not 'idle' (#245): nothing has synced yet this session, and the
  // outbox may already hold waiting changes. The first run below
  // settles the state honestly (idle only over an empty outbox).
  syncClient.status = {
    state: syncClient.pendingCount() > 0 ? 'pending' : 'syncing',
    email: me?.email ?? session.user?.email ?? undefined,
  };

  pushScheduler = createPushScheduler(() => void syncClient.sync());
  offCol = col.subscribe(() => {
    // Remote applies emit too, and the outbox can be non-empty through
    // a whole pull (quarantined events, held-back entries): scheduling
    // on those emits would chain sync runs back to back forever. Only
    // a local change schedules a push; anything a pull itself journals
    // (a merged note) is drained by the run's own re-push pass.
    if (col.isApplyingRemote) return;
    if (syncClient.pendingCount() === 0) return;
    // Say so at once (#245): the status must not keep reading
    // 'Up to date' through the debounce window.
    syncClient.markPending();
    pushScheduler?.noteChange();
  });
  interval = setInterval(() => void syncClient.sync(), 60_000);
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  await syncClient.sync();
  if (generation !== syncGeneration || !started) return;
  if (me) {
    try {
      const n = await loadServerContent(col);
      if (n) toast(`Loaded ${n} notes from the server`);
    } catch (e) {
      console.warn('content load failed', e);
    }
    await syncClient.sync();
    if (generation !== syncGeneration || !started) return;
  }

}

/**
 * Stops the sync timers and listeners (e.g. on sign-out, before the next
 * account's collection opens). Bumps the generation so a start whose
 * identity check is still in flight is superseded. The sync client itself
 * is stopped by the account session teardown, not here.
 */
export function stopServerSync() {
  syncGeneration++;
  if (!started) return;
  started = false;
  pushScheduler?.cancel();
  pushScheduler = undefined;
  clearInterval(interval);
  offCol?.();
  offCol = undefined;
  window.removeEventListener('online', onOnline);
  window.removeEventListener('pagehide', onPageHide);
  document.removeEventListener('visibilitychange', onVisibility);
}

export async function reloadServerContent() {
  try {
    const n = await loadServerContent(col, true);
    toast(n ? `Updated ${n} notes from the server` : 'Content is up to date');
    await syncClient.sync();
  } catch (e) {
    toast((e as Error).message);
  }
}
