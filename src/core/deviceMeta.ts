/**
 * Device-level metadata (issue #33, FIREBASE_SYNC_DESIGN.md §12): the list
 * of accounts known on this device, the legacy-migration marker, and the
 * startup-mode choice (#341). This lives in its own tiny IndexedDB
 * database (`anki-web-meta`), separate from
 * every account's collection database, so it survives sign-out and is never
 * wiped by an account-scoped erase.
 */
import { openDB, type IDBPDatabase } from 'idb';
import { DEVICE_META_DB_NAME } from './accounts';

/** Which screen a signed-out launch opens: the local collection or sign-in. */
export type StartupMode = 'local' | 'auth';

export interface KnownAccount {
  uid: string;
  email: string | null;
  lastSeen: number;
}

/** The device-level metadata surface the account session needs. */
export interface DeviceMetaLike {
  getKnownAccounts(): Promise<KnownAccount[]>;
  recordAccount(uid: string, email: string | null): Promise<void>;
  /** Removes an account from the known-accounts list (account deletion, issue #35). */
  removeAccount(uid: string): Promise<void>;
  getLegacyMigratedTo(): Promise<string | null>;
  setLegacyMigratedTo(uid: string): Promise<void>;
  /**
   * The last explicit startup choice on this device (#341): 'local'
   * after "Continue without an account", 'auth' after signing in,
   * signing out, or asking for the sign-in screen. Null when no
   * choice has been recorded yet (a device from before this existed).
   */
  getStartupMode(): Promise<StartupMode | null>;
  setStartupMode(mode: StartupMode): Promise<void>;
}

interface KvRow {
  key: string;
  value: unknown;
}

export class DeviceMetaStore implements DeviceMetaLike {
  private db: Promise<IDBPDatabase> | null = null;

  constructor(private dbName = DEVICE_META_DB_NAME) {}

  private open(): Promise<IDBPDatabase> {
    if (!this.db) {
      this.db = openDB(this.dbName, 1, {
        upgrade(db) {
          db.createObjectStore('kv', { keyPath: 'key' });
        },
      });
    }
    return this.db;
  }

  private async get<T>(key: string): Promise<T | undefined> {
    const db = await this.open();
    return (await db.get('kv', key))?.value as T | undefined;
  }

  private async set(key: string, value: unknown): Promise<void> {
    const db = await this.open();
    await db.put('kv', { key, value } satisfies KvRow);
  }

  /** Accounts that have signed in on this device, most recent first. */
  async getKnownAccounts(): Promise<KnownAccount[]> {
    return (await this.get<KnownAccount[]>('accounts')) ?? [];
  }

  async recordAccount(uid: string, email: string | null): Promise<void> {
    const accounts = (await this.getKnownAccounts()).filter((a) => a.uid !== uid);
    accounts.unshift({ uid, email, lastSeen: Date.now() });
    await this.set('accounts', accounts.slice(0, 5));
  }

  async removeAccount(uid: string): Promise<void> {
    const accounts = (await this.getKnownAccounts()).filter((a) => a.uid !== uid);
    await this.set('accounts', accounts);
  }

  /** The account the pre-auth `anki-web` database was copied into, if any. */
  async getLegacyMigratedTo(): Promise<string | null> {
    return (await this.get<string>('legacyMigratedTo')) ?? null;
  }

  async setLegacyMigratedTo(uid: string): Promise<void> {
    await this.set('legacyMigratedTo', uid);
  }

  async getStartupMode(): Promise<StartupMode | null> {
    const mode = await this.get<string>('startupMode');
    return mode === 'local' || mode === 'auth' ? mode : null;
  }

  async setStartupMode(mode: StartupMode): Promise<void> {
    await this.set('startupMode', mode);
  }

  async close(): Promise<void> {
    if (!this.db) return;
    const db = await this.db;
    this.db = null;
    db.close();
  }
}

/** The shared device-level store used by the running app. */
export const deviceMeta = new DeviceMetaStore();
