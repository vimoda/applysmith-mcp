import { createAccountRepository } from './adapters/postgres/accounts.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { createProfileRepository } from './adapters/postgres/profiles.ts';
import { createTokenVerifier } from './adapters/token-verifier.ts';
import { loadConfig } from './config.ts';
import { createHttpServer } from './http.ts';

function fail(error: Error): never {
  console.error(`applysmith cannot start: ${error.message}`);
  process.exit(1);
}

let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  fail(error as Error);
}
const { host, port, allowedHosts, auth: { audience } } = config;

const pool = createPool(config.databaseUrl);
const server = createHttpServer({
  verify: createTokenVerifier(config.auth),
  allowedHosts,
  accounts: createAccountRepository(pool),
  profiles: createProfileRepository(pool),
});

server.on('error', fail);
server.listen(port, host, () => {
  console.error(`applysmith listening on http://${host}:${port}/mcp`);
  if (!audience) console.error('warning: AUTH_ALLOW_ANY_AUDIENCE is set, tokens for any audience of this issuer are accepted');
});

// As PID 1 in a container, Node ignores these signals unless handled.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
