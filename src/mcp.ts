import { setTimeout as sleep } from 'node:timers/promises';
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { registerAccountTools } from './adapters/mcp/account-tools.ts';
import { registerProfileTools } from './adapters/mcp/profile-tools.ts';
import type { AccountRepository } from './domain/account.ts';
import type { ProfileRepository } from './domain/profile.ts';

export interface Repositories {
  accounts?: AccountRepository;
  profiles?: ProfileRepository;
}

export function createMcpServer({ accounts, profiles }: Repositories = {}, subject?: string): McpServer {
  const server = new McpServer({ name: 'applysmith', version: '0.0.1' });

  server.registerTool(
    'account_ping',
    {
      description: 'Check connectivity and progress streaming. Emits one progress notification per step.',
      inputSchema: z.object({
        steps: z.number().int().min(1).max(20).default(3),
        delayMs: z.number().int().min(0).max(2000).default(0).describe('Pause before each step, to observe streaming.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ steps, delayMs }, ctx) => {
      const progressToken = ctx.mcpReq._meta?.progressToken;
      for (let step = 1; step <= steps && !ctx.mcpReq.signal.aborted; step++) {
        if (delayMs > 0) await sleep(delayMs, undefined, { signal: ctx.mcpReq.signal });
        if (progressToken !== undefined) {
          await ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, progress: step, total: steps },
          });
        }
      }
      return { content: [{ type: 'text', text: `pong after ${steps} steps` }] };
    },
  );

  if (accounts && subject) registerAccountTools(server, accounts, subject);
  if (profiles && subject) registerProfileTools(server, profiles, subject);

  return server;
}
