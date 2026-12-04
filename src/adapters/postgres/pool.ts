import pg from 'pg';

const CONNECT_TIMEOUT_MS = 5000;
const EXTRA_WAIT_FOR_A_SILENT_SERVER_MS = 2000;

export const logLostConnection = (error: Error) => console.error(`database connection lost: ${error.message}`);

export function createPool(connectionString: string, timeoutMs = 10_000): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: timeoutMs,
    query_timeout: timeoutMs + EXTRA_WAIT_FOR_A_SILENT_SERVER_MS,
    idle_in_transaction_session_timeout: timeoutMs,
  });
  pool.on('error', logLostConnection);
  return pool;
}
