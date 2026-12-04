import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import { openStorage } from '../../src/adapters/storage.ts';

export const sqlite = process.env.TEST_STORAGE === 'sqlite';

export function openTestStorage() {
  if (!sqlite) return { ...openStorage(inject('appUrl')), path: undefined };
  const dir = mkdtempSync(join(tmpdir(), 'applysmith-sqlite-'));
  const path = join(dir, 'test.db');
  const storage = openStorage(`sqlite:${path}`);
  return {
    ...storage,
    path,
    async close() {
      await storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
