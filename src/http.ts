import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
import { type Identity, KeysUnavailable, type VerifyToken } from './adapters/token-verifier.ts';
import { hostName } from './host.ts';
import { oneLine } from './log.ts';
import { createMcpServer, type Repositories } from './mcp.ts';
import { readMessage, Refused } from './request-body.ts';

const ALLOWED_ORIGINS = new Set(['https://claude.ai']);
const MAX_DISCARDED_BYTES = 20_000_000;
const MAX_DISCARD_MS = 5000;

export interface HttpDependencies extends Repositories {
  verify: VerifyToken;
  allowedHosts: string[];
}

function refuseAndDiscardTheRest(req: IncomingMessage, res: ServerResponse, refusal: Refused): void {
  const body = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: refusal.message } });
  res.writeHead(refusal.status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
  res.write(body);
  discardUpToLimit(req, () => res.end());
}

function discardUpToLimit(req: IncomingMessage, done: () => void): void {
  let discarded = 0;
  const finish = () => {
    clearTimeout(deadline);
    req.off('data', count).off('end', finish).off('close', finish);
    done();
  };
  const count = (chunk: Buffer) => {
    discarded += chunk.length;
    if (discarded > MAX_DISCARDED_BYTES) finish();
  };
  const deadline = setTimeout(finish, MAX_DISCARD_MS);
  if (req.readableEnded) finish();
  else req.on('data', count).on('end', finish).on('close', finish).resume();
}

function isTrustedCaller({ origin, host }: IncomingMessage['headers'], allowedHosts: string[]): boolean {
  const name = hostName(host);
  const isAllowedHost = name !== undefined && allowedHosts.includes(name);
  return isAllowedHost && (origin === undefined || ALLOWED_ORIGINS.has(origin));
}

export function createHttpServer({ verify, allowedHosts, ...repositories }: HttpDependencies): Server {
  const log = (error: Error) => console.error(`mcp error: ${oneLine(error.message)}`);
  const mcp = toNodeHandler(createMcpHandler(({ authInfo }) => createMcpServer(repositories, authInfo?.extra?.subject as string | undefined), { responseMode: 'sse', onerror: log }), { onerror: log });

  async function handleMcp(req: IncomingMessage & { auth?: AuthInfo }, res: ServerResponse) {
    let identity: Identity | null;
    try {
      identity = await verify(req.headers.authorization);
    } catch (error) {
      if (!(error instanceof KeysUnavailable)) throw error;
      log(error);
      res.writeHead(503, { 'retry-after': '30' }).end();
      return;
    }
    if (!identity) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    const auth: AuthInfo = { token: '', clientId: '', scopes: identity.scopes, extra: { subject: identity.subject } };
    let message: unknown;
    try {
      if (req.method === 'POST') message = await readMessage(req);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuseAndDiscardTheRest(req, res, error);
      return;
    }
    await mcp(Object.assign(req, { auth }), res, message);
  }

  return createServer((req, res) => {
    if (!isTrustedCaller(req.headers, allowedHosts)) {
      res.writeHead(403).end();
      return;
    }
    const path = req.url?.split('?')[0];
    if (path === '/mcp') {
      handleMcp(req, res).catch((error: Error) => {
        log(error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    } else if (path === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok' }));
    } else {
      res.writeHead(404).end();
    }
  });
}
