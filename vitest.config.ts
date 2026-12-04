import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'postgres', include: ['test/**/*.test.ts'], exclude: ['test/local.test.ts'], globalSetup: './test/support/postgres.ts' } },
      // The same behaviour on SQLite. It needs no Docker.
      { test: { name: 'sqlite', include: ['test/storage.test.ts', 'test/account-tools.test.ts', 'test/profile.test.ts', 'test/local.test.ts'], env: { TEST_STORAGE: 'sqlite' } } },
    ],
  },
});
