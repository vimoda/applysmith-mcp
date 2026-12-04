import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

const DIRECTORY = new URL('../../../migrations/', import.meta.url);

/** Apply pending migrations as the database owner and set the application role password. */
export async function migrate(adminUrl: string, appPassword: string): Promise<void> {
  const client = new pg.Client(adminUrl);
  await client.connect();
  try {
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtext('applysmith:migrate'))");
    await client.query('create table if not exists schema_migrations (name text primary key)');
    for (const name of readdirSync(DIRECTORY).filter((file) => file.endsWith('.sql')).sort()) {
      if ((await client.query('select 1 from schema_migrations where name = $1', [name])).rowCount) continue;
      await client.query(readFileSync(new URL(name, DIRECTORY), 'utf8'));
      await client.query('insert into schema_migrations (name) values ($1)', [name]);
    }
    await client.query(`alter role applysmith_app password ${client.escapeLiteral(appPassword)}`);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    await client.end();
  }
}
