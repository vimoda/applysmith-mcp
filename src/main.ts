import { openStorage } from './adapters/storage.ts';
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

let storage;
try {
  storage = openStorage(config.databaseUrl);
} catch (error) {
  fail(error as Error);
}
const server = createHttpServer({
  verify: createTokenVerifier(config.auth),
  allowedHosts,
  accounts: storage.accounts,
  profiles: storage.profiles,
});

server.on('error', fail);
server.listen(port, host, () => {
  console.error(`applysmith listening on http://${host}:${port}/mcp`);
  if (!audience) console.error('warning: AUTH_ALLOW_ANY_AUDIENCE is set, tokens for any audience of this issuer are accepted');
});

function stopCleanlyOnSignalsThatAContainersFirstProcessWouldIgnore() {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
stopCleanlyOnSignalsThatAContainersFirstProcessWouldIgnore();
