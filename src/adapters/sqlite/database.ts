import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../../../migrations/sqlite/', import.meta.url);

/** Open (and create or upgrade) the database file. It holds personal data: only its owner may read it. */
export function openDatabase(file: string): DatabaseSync {
  // Absolute, so SQLite never reads it as a "file:" URI with a different name and permissions.
  const path = resolve(file);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
  return whenFree(() => {
    const db = new DatabaseSync(path);
    try {
      // A short wait: the driver is synchronous, so waiting for a lock stops the whole process.
      db.exec('pragma busy_timeout = 2000; pragma journal_mode = wal; pragma foreign_keys = on; pragma secure_delete = on');
      migrate(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  });
}

/** Switching a new file to WAL ignores the busy timeout, so processes starting together must retry. */
function whenFree<T>(work: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt === 100 || !(error as Error).message.includes('locked')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.random() * 30);
    }
  }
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

/** SQLite would keep what PostgreSQL rejects; both storages must accept the same text. */
export function requireStorable(value: unknown): void {
  if (typeof value === 'string') {
    if (value.includes('\0') || !value.isWellFormed()) throw new Error('the text holds a NUL or a lone surrogate');
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      requireStorable(key);
      requireStorable(child);
    }
  }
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
      requireStorable(subject);
      db.prepare('insert into users (id) values (?) on conflict do nothing').run(subject);
      return work();
    });
}
