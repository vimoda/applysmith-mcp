import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../../../migrations/sqlite/', import.meta.url);

/** Open (and create or upgrade) the database file. It holds personal data: only its owner may read it. */
export function openDatabase(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma foreign_keys = on; pragma secure_delete = on');
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  transaction(db, () => {
    const applied = Number(db.prepare('pragma user_version').get()!.user_version);
    const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql')).sort();
    for (const [index, name] of files.entries()) {
      if (index < applied) continue;
      db.exec(readFileSync(new URL(name, MIGRATIONS), 'utf8'));
      db.exec(`pragma user_version = ${index + 1}`);
    }
  });
}

/** `work` is synchronous on purpose: nothing else in this process can run inside the transaction. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('begin immediate');
  try {
    const result = work();
    db.exec('commit');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('rollback');
    throw error;
  }
}

/** One transaction acting for the subject. Creates the account on first use. */
export function userTransactions(db: DatabaseSync) {
  return async <T>(subject: string, work: () => T): Promise<T> =>
    transaction(db, () => {
      db.prepare('insert into users (id) values (?) on conflict do nothing').run(subject);
      return work();
    });
}
