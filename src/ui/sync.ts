import { useEffect, useState } from 'preact/hooks';
import type { Collection } from '../core/collection';
import type { SyncClientLike, SyncStatus } from '../sync/client';
import { col, session, syncClient } from './session';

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
 * Generation counter for startServerSync. Every start claims a fresh
 * generation and every stop bumps it, so a start superseded by a
 * stop/start pair (rapid sign-out/sign-in) cannot leave a second set
 * of timers and listeners registered against the new session: the
 * superseded start's first sync may still be in flight, but its
 * registration was already torn down by the stop, and it registers
 * nothing further when it resumes.
 */
let syncGeneration = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let offCol: (() => void) | undefined;
let pushScheduler: PushScheduler | undefined;
let onOnline: (() => void) | undefined;
let onVisibility: (() => void) | undefined;
let onPageHide: (() => void) | undefined;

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

/**
 * Connects the sync timers and listeners for the current session.
 * Firestore is the only sync transport, so this is a no-op unless the
 * session's client is the Firestore client: guest, local-only, and
 * signed-out sessions register nothing and make no requests. The
 * client and collection are injectable for tests; production uses the
 * session's live bindings.
 */
export async function startServerSync(
  client: SyncClientLike = syncClient,
  collection: Collection = col,
) {
  if (started || client.kind !== 'firestore') return;
  started = true;
  const generation = ++syncGeneration;
  // Not 'idle' (#245): nothing has synced yet this session, and the
  // outbox may already hold waiting changes. The first run below
  // settles the state honestly (idle only over an empty outbox).
  client.status = {
    state: client.pendingCount() > 0 ? 'pending' : 'syncing',
    email: session.user?.email ?? undefined,
  };

  pushScheduler = createPushScheduler(() => void client.sync());
  offCol = collection.subscribe(() => {
    // Remote applies emit too, and the outbox can be non-empty through
    // a whole pull (quarantined events, held-back entries): scheduling
    // on those emits would chain sync runs back to back forever. Only
    // a local change schedules a push; anything a pull itself journals
    // (a merged note) is drained by the run's own re-push pass.
    if (collection.isApplyingRemote) return;
    if (client.pendingCount() === 0) return;
    // Say so at once (#245): the status must not keep reading
    // 'Up to date' through the debounce window.
    client.markPending();
    pushScheduler?.noteChange();
  });
  interval = setInterval(() => void client.sync(), 60_000);
  onOnline = () => void client.sync();
  onVisibility = () => {
    if (document.visibilityState === 'visible') {
      void client.sync();
    } else {
      // Hiding is the last reliable chance to push before the OS may
      // freeze or kill the page (#245): attempt the waiting push now
      // instead of leaving it to a debounce timer that may never fire.
      // Best effort — the outbox is durable, so anything that does not
      // land still syncs on the next launch.
      pushScheduler?.flush();
    }
  };
  onPageHide = () => pushScheduler?.flush();
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  await client.sync();
  // A stop — or a stop/start pair — that landed while the first sync
  // was in flight owns the registration now; this start adds nothing.
  if (generation !== syncGeneration || !started) return;
}

/**
 * Stops the sync timers and listeners (e.g. on sign-out, before the next
 * account's collection opens). Bumps the generation so a start whose
 * first sync is still in flight is superseded. The sync client itself
 * is stopped by the account session teardown, not here.
 */
export function stopServerSync() {
  syncGeneration++;
  if (!started) return;
  started = false;
  pushScheduler?.cancel();
  pushScheduler = undefined;
  clearInterval(interval);
  interval = undefined;
  offCol?.();
  offCol = undefined;
  if (onOnline) window.removeEventListener('online', onOnline);
  if (onPageHide) window.removeEventListener('pagehide', onPageHide);
  if (onVisibility) document.removeEventListener('visibilitychange', onVisibility);
  onOnline = undefined;
  onPageHide = undefined;
  onVisibility = undefined;
}
