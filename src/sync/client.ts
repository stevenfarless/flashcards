// Sync status shared by the Firestore sync client and the local-only
// client. Firestore (src/sync/firestoreTransport.ts) is the only sync
// transport; a signed-out or local-only session gets LocalSyncClient,
// which never touches the network. IndexedDB stays the source of truth
// either way.

export interface SyncStatus {
  /**
   * 'idle' means up to date: the outbox is empty. 'pending' means
   * changes are waiting to be pushed (#245) — a client must never
   * report 'idle' while its outbox is non-empty, and the Settings
   * label is derived from the outbox count as well (syncStatusLabel),
   * so a stale state cannot read 'Up to date' over waiting changes.
   * 'disabled' means no sync transport is active (local-only use).
   */
  state: 'disabled' | 'idle' | 'pending' | 'syncing' | 'offline' | 'error' | 'quota';
  message?: string;
  lastSync?: number;
  email?: string;
}

/**
 * The Settings sync label, derived from the client state AND the live
 * outbox count (#245). Any non-empty outbox outranks an 'idle' report:
 * the label reads as waiting, never 'Up to date'.
 */
export function syncStatusLabel(status: SyncStatus, pending: number): string {
  if (pending > 0 && (status.state === 'idle' || status.state === 'pending')) {
    return 'Changes waiting to sync';
  }
  switch (status.state) {
    case 'idle':
      return 'Up to date';
    case 'pending':
      return 'Changes waiting to sync';
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return 'Offline — changes are kept and sent later';
    case 'error':
      return 'Sync error';
    case 'quota':
      return 'Sync paused — shared quota used up';
    case 'disabled':
      return 'Local only';
  }
}

/**
 * The surface the UI and session depend on. A signed-in account gets
 * the Firestore sync client (kind 'firestore', issue #34); every other
 * session — signed out, local-only, or still loading — gets the
 * local-only client (kind 'local'), so UI code never has to branch on
 * a missing client.
 */
export interface SyncClientLike {
  readonly kind: 'local' | 'firestore';
  status: SyncStatus;
  onChange(fn: () => void): () => void;
  sync(): Promise<void>;
  stop(): void;
  /** Changes still waiting to be pushed, in this client's outbox terms. */
  pendingCount(): number;
  /**
   * Notes that a local change is waiting (#245): an 'idle' client
   * becomes 'pending' at once, instead of reading 'Up to date' until
   * the next scheduled push starts. Other states already say more
   * (syncing, offline, error, quota) and are left alone.
   */
  markPending(): void;
  /**
   * Deletes every document in the signed-in user's Firestore subtree
   * and returns the count (issue #35). Only the Firestore client
   * implements it; the local-only client has no server data.
   */
  deleteAccountData?: () => Promise<number>;
}

/**
 * The sync client for sessions with no account sync: guest and
 * local-only use, the signed-out placeholder, and signed-in sessions
 * on a build without Firebase configuration. It holds no collection
 * reference and makes no requests; local changes stay in IndexedDB
 * (and in the sync journal, so a later sign-in can still push them).
 * pendingCount is 0 because nothing is waiting on a transport —
 * Settings reads 'Local only', never a pending count.
 */
export class LocalSyncClient implements SyncClientLike {
  readonly kind = 'local' as const;
  status: SyncStatus = { state: 'disabled' };
  private listeners = new Set<() => void>();

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async sync(): Promise<void> {}

  stop() {
    this.status = { state: 'disabled' };
    for (const l of this.listeners) l();
  }

  pendingCount(): number {
    return 0;
  }

  markPending() {}
}
