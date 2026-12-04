import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
import { type Identity, KeysUnavailable, type VerifyToken } from './adapters/token-verifier.ts';
import { hostName } from './host.ts';
import { oneLine } from './log.ts';
import { createMcpServer, type Repositories } from './mcp.ts';
import { readMessage, Refused } from './request-body.ts';

const ALLOWED_ORIGINS = new Set(['https://claude.ai']);

export interface HttpDependencies extends Repositories {
  verify: VerifyToken;
  allowedHosts: string[];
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
      // Close: the rest of a refused body is not worth reading.
      res.writeHead(error.status, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: error.message } }));
      req.resume();
      return;
    }
    await mcp(Object.assign(req, { auth }), res, message);
  }

  return createServer((req, res) => {
    const { origin, host } = req.headers;
    const name = hostName(host);
    // Host stops DNS rebinding; Origin is required by the MCP spec.
    if (!name || !allowedHosts.includes(name) || (origin !== undefined && !ALLOWED_ORIGINS.has(origin))) {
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
