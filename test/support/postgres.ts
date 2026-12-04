import { execFileSync } from 'node:child_process';
import type { TestProject } from 'vitest/node';
import pg from 'pg';
import { migrate } from '../../src/adapters/postgres/migrate.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
  }
}

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

/** One throwaway Postgres container for the whole run, published on localhost only. */
export default async function setup(project: TestProject) {
  const id = docker('run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=admin', '-p', '127.0.0.1::5432', 'postgres:17-alpine');
  const port = docker('port', id, '5432/tcp').split(':').pop();
  const adminUrl = `postgres://postgres:admin@127.0.0.1:${port}/postgres`;

  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client(adminUrl);
    try {
      await client.connect();
      await client.end();
      break;
    } catch (error) {
      if (attempt === 100) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  await migrate(adminUrl, 'app-secret');
  await migrate(adminUrl, 'app-secret'); // running twice must be harmless

  project.provide('adminUrl', adminUrl);
  project.provide('appUrl', `postgres://applysmith_app:app-secret@127.0.0.1:${port}/postgres`);

  return () => {
    docker('stop', id);
  };
}
