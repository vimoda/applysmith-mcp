import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../../../migrations/sqlite/', import.meta.url);
const LOCK_WAIT_THAT_FREEZES_THE_PROCESS_MS = 2000;
const MAX_OPEN_ATTEMPTS = 100;

export function openDatabase(file: string): DatabaseSync {
  const path = asPlainFilePath(file);
  createOwnerOnlyFile(path);
  return retryWhileLocked(() => {
    const db = new DatabaseSync(path);
    try {
      db.exec(`pragma busy_timeout = ${LOCK_WAIT_THAT_FREEZES_THE_PROCESS_MS}; pragma journal_mode = wal; pragma foreign_keys = on; pragma secure_delete = on`);
      migrate(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  });
}

const asPlainFilePath = (file: string) => resolve(file);

function createOwnerOnlyFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
}

const sleepSynchronously = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function retryWhileLocked<T>(work: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt === MAX_OPEN_ATTEMPTS || !(error as Error).message.includes('locked')) throw error;
      sleepSynchronously(20 + Math.random() * 30);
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

export function rejectTextPostgresCannotStore(value: unknown): void {
  if (typeof value === 'string') {
    if (value.includes('\0') || !value.isWellFormed()) throw new Error('the text holds a NUL or a lone surrogate');
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      rejectTextPostgresCannotStore(key);
      rejectTextPostgresCannotStore(child);
    }
  }
}

export function transaction<T>(db: DatabaseSync, synchronousWork: () => T): T {
  db.exec('begin immediate');
  try {
    const result = synchronousWork();
    db.exec('commit');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('rollback');
    throw error;
  }
}

const createAccountIfMissing = (db: DatabaseSync, subject: string) => db.prepare('insert into users (id) values (?) on conflict do nothing').run(subject);

export function createAccountTransactions(db: DatabaseSync) {
  return async <T>(subject: string, work: () => T): Promise<T> =>
    transaction(db, () => {
      rejectTextPostgresCannotStore(subject);
      createAccountIfMissing(db, subject);
      return work();
    });
}
