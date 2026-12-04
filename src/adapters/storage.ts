import { createAccountRepository as postgresAccounts } from './postgres/accounts.ts';
import { createPool } from './postgres/pool.ts';
import { createProfileRepository as postgresProfiles } from './postgres/profiles.ts';
import { createAccountRepository as sqliteAccounts } from './sqlite/accounts.ts';
import { openDatabase } from './sqlite/database.ts';
import { createProfileRepository as sqliteProfiles } from './sqlite/profiles.ts';
import type { AccountRepository } from '../domain/account.ts';
import type { ProfileRepository } from '../domain/profile.ts';

export const SQLITE_PREFIX = 'sqlite:';

export interface Storage {
  accounts: AccountRepository;
  profiles: ProfileRepository;
  close(): Promise<void>;
}

/** `sqlite:<file>` for local use; anything else is a PostgreSQL connection string. */
export function openStorage(databaseUrl: string): Storage {
  if (databaseUrl.startsWith(SQLITE_PREFIX)) {
    const db = openDatabase(databaseUrl.slice(SQLITE_PREFIX.length));
    return { accounts: sqliteAccounts(db), profiles: sqliteProfiles(db), close: async () => db.close() };
  }
  const pool = createPool(databaseUrl);
  return { accounts: postgresAccounts(pool), profiles: postgresProfiles(pool), close: () => pool.end() };
}
