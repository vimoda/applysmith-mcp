import pg from 'pg';

/** Every wait is bounded: a stuck database fails the request instead of holding a connection forever. */
export function createPool(connectionString: string, timeoutMs = 10_000): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    // The server cancels the statement; the client limit covers a server that stops answering.
    statement_timeout: timeoutMs,
    query_timeout: timeoutMs + 2000,
    idle_in_transaction_session_timeout: timeoutMs,
  });
  // An idle connection dropping must not take the process down.
  pool.on('error', (error) => console.error(`database connection lost: ${error.message}`));
  return pool;
}
