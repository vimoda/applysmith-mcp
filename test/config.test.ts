import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.ts';

const base = { AUTH_ISSUER: 'https://issuer.test/', AUTH_AUDIENCE: 'https://applysmith.test', DATABASE_URL: 'postgres://u:p@db/app' };

test('defaults', () => {
  expect(loadConfig(base)).toEqual({
    host: '127.0.0.1',
    port: 8000,
    allowedHosts: ['127.0.0.1', 'localhost'],
    databaseUrl: base.DATABASE_URL,
    auth: { issuer: base.AUTH_ISSUER, jwksUrl: 'https://issuer.test/.well-known/jwks.json', scope: 'mcp:access', audience: base.AUTH_AUDIENCE },
  });
});

test.each(['abc', '', '70000', '1.5'])('rejects PORT %j', (PORT) => {
  expect(() => loadConfig({ ...base, PORT })).toThrow('PORT');
});

test.each(['AUTH_ISSUER', 'DATABASE_URL'])('requires %s', (name) => {
  expect(() => loadConfig({ ...base, [name]: '' })).toThrow(name);
});

test('allowed hosts ignore case and port', () => {
  expect(loadConfig({ ...base, ALLOWED_HOSTS: ' AppLySmith:8000 , [::1]:9, ' }).allowedHosts).toEqual(['applysmith', '[::1]']);
});

test.each(['http://applysmith', 'a b', ' , '])('rejects ALLOWED_HOSTS %j', (ALLOWED_HOSTS) => {
  expect(() => loadConfig({ ...base, ALLOWED_HOSTS })).toThrow('ALLOWED_HOSTS');
});

test('the audience is required', () => {
  expect(loadConfig(base).auth.audience).toBe('https://applysmith.test');
  for (const env of [{ AUTH_AUDIENCE: '' }, { AUTH_AUDIENCE: undefined }, { AUTH_AUDIENCE: '', AUTH_ALLOW_ANY_AUDIENCE: 'yes' }]) {
    expect(() => loadConfig({ ...base, ...env })).toThrow('AUTH_AUDIENCE');
  }
});

test('accepting any audience has to be asked for', () => {
  expect(loadConfig({ ...base, AUTH_AUDIENCE: '', AUTH_ALLOW_ANY_AUDIENCE: 'true' }).auth.audience).toBeUndefined();
  expect(loadConfig({ ...base, AUTH_ALLOW_ANY_AUDIENCE: 'true' }).auth.audience).toBe('https://applysmith.test');
});

test.each(['127.0.0.1', 'localhost', '::1', undefined])('SQLite may be served on the loopback host %s', (host) => {
  expect(loadConfig({ ...base, DATABASE_URL: 'sqlite:/data/app.db', HOST: host }).databaseUrl).toBe('sqlite:/data/app.db');
});

test.each(['0.0.0.0', '::', '192.168.1.10', 'applysmith.example', ''])('SQLite is refused on the host "%s"', (host) => {
  expect(() => loadConfig({ ...base, DATABASE_URL: 'sqlite:/data/app.db', HOST: host })).toThrow('loopback');
});

test('SQLite needs a file path, and PostgreSQL may listen anywhere', () => {
  expect(() => loadConfig({ ...base, DATABASE_URL: 'sqlite:' })).toThrow('file path');
  expect(() => loadConfig({ ...base, DATABASE_URL: 'sqlite::memory:' })).toThrow('file path');
  expect(() => loadConfig({ ...base, DATABASE_URL: 'sqlite:file:/data/app.db' })).toThrow('file path');
  expect(loadConfig({ ...base, HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
});
