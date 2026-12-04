import type pg from 'pg';

/** One transaction bound to the subject, which is what row-level security reads. Creates the account on first use. */
export function userTransactions(pool: pg.Pool) {
  return async function asUser<T>(subject: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    // The pool only listens to idle clients; without this a dropped connection ends the process.
    let broken: Error | undefined;
    const lost = (error: Error) => {
      broken = error;
      console.error(`database connection lost: ${error.message}`);
    };
    client.on('error', lost);
    try {
      await client.query('begin');
      await client.query("select set_config('app.user_id', $1, true)", [subject]);
      await client.query('insert into users (id) values ($1) on conflict do nothing', [subject]);
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      // A connection that cannot roll back is unusable: drop it instead of reusing it.
      await client.query('rollback').catch((failure: Error) => (broken ??= failure));
      throw error;
    } finally {
      client.off('error', lost);
      client.release(broken);
    }
  }
}
