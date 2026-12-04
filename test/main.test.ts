import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';

test.each(['SIGTERM', 'SIGINT'] as const)('%s stops the server cleanly', async (signal) => {
  const child = spawn(process.execPath, ['src/main.ts'], { env: { ...process.env, PORT: '0', AUTH_ISSUER: 'https://issuer.test', AUTH_AUDIENCE: 'https://applysmith.test', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/app' } });
  await once(child.stderr, 'data');

  child.kill(signal);

  expect(await once(child, 'exit')).toEqual([0, null]);
});
