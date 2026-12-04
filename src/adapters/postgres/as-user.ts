import type pg from 'pg';
import { logLostConnection } from './pool.ts';

function trackBrokenConnection(client: pg.PoolClient) {
  let broken: Error | undefined;
  const onError = (error: Error) => {
    broken = error;
    logLostConnection(error);
  };
  client.on('error', onError);
  return {
    rollback: () => client.query('rollback').catch((failure: Error) => void (broken ??= failure)),
    releaseOrDiscard() {
      client.off('error', onError);
      client.release(broken);
    },
  };
}

async function bindSubjectAndCreateAccount(client: pg.PoolClient, subject: string) {
  await client.query("select set_config('app.user_id', $1, true)", [subject]);
  await client.query('insert into users (id) values ($1) on conflict do nothing', [subject]);
}

export function createAccountTransactions(pool: pg.Pool) {
  return async function asUser<T>(subject: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const connection = trackBrokenConnection(client);
    try {
      await client.query('begin');
      await bindSubjectAndCreateAccount(client, subject);
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.releaseOrDiscard();
    }
  };
}
