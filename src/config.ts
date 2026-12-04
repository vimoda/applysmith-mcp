import type { AuthConfig } from './adapters/token-verifier.ts';
import { SQLITE_PREFIX } from './adapters/storage.ts';
import { hostName } from './host.ts';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export interface Config {
  host: string;
  port: number;
  allowedHosts: string[];
  databaseUrl: string;
  auth: AuthConfig;
}

function requireAudienceUnlessWaived(audience: string | undefined, waiver: string | undefined): void {
  if (!audience && waiver !== 'true') {
    throw new Error('AUTH_AUDIENCE is required. If your issuer cannot set an audience, set AUTH_ALLOW_ANY_AUDIENCE=true.');
  }
}

function requireSqliteToStayOnThisMachine(databaseUrl: string, host: string): void {
  if (!databaseUrl.startsWith(SQLITE_PREFIX)) return;
  const path = databaseUrl.slice(SQLITE_PREFIX.length);
  if (!path || path.startsWith(':') || path.startsWith('file:')) throw new Error('DATABASE_URL needs a file path after "sqlite:"');
  if (!LOOPBACK.has(host)) throw new Error(`SQLite is only served on a loopback HOST, got "${host}". Use PostgreSQL to serve others.`);
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };

  const rawPort = env.PORT ?? '8000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) throw new Error(`PORT must be an integer from 0 to 65535, got "${rawPort}"`);

  const entries = (env.ALLOWED_HOSTS ?? '127.0.0.1,localhost').split(',').map((entry) => entry.trim()).filter(Boolean);
  const allowedHosts = entries.map((entry) => {
    const name = hostName(entry);
    if (!name) throw new Error(`ALLOWED_HOSTS has an invalid host: "${entry}"`);
    return name;
  });
  if (allowedHosts.length === 0) throw new Error('ALLOWED_HOSTS must name at least one host');

  const issuer = required('AUTH_ISSUER');
  const audience = env.AUTH_AUDIENCE || undefined;
  requireAudienceUnlessWaived(audience, env.AUTH_ALLOW_ANY_AUDIENCE);
  const host = env.HOST ?? '127.0.0.1';
  const databaseUrl = required('DATABASE_URL');
  requireSqliteToStayOnThisMachine(databaseUrl, host);
  return {
    host,
    port,
    allowedHosts,
    databaseUrl,
    auth: {
      issuer,
      jwksUrl: env.AUTH_JWKS_URL || `${issuer.replace(/\/$/, '')}/.well-known/jwks.json`,
      scope: env.AUTH_REQUIRED_SCOPE || 'mcp:access',
      audience,
    },
  };
}
