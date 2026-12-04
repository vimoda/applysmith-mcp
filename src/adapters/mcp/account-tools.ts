import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { type AccountRepository, PURPOSES, ROLES } from '../../domain/account.ts';
import { replyFor } from './reply.ts';

const reply = replyFor('account');

export function registerAccountTools(server: McpServer, accounts: AccountRepository, subject: string): void {
  server.registerTool(
    'account_get',
    { description: 'Your account: roles and the latest consent decisions.', annotations: { readOnlyHint: false, idempotentHint: true } },
    () => reply(() => accounts.get(subject)),
  );

  server.registerTool(
    'account_set_roles',
    {
      description: 'Choose how you use applysmith. Replaces your roles. Recruiter features stay locked until the recruiter is verified.',
      inputSchema: z.object({ roles: z.array(z.enum(ROLES)).min(1).max(10) }),
      annotations: { idempotentHint: true },
    },
    ({ roles }) => reply(() => accounts.setRoles(subject, roles)),
  );

  server.registerTool(
    'account_consent',
    {
      description: 'Record that the user grants or revokes a consent. Ask the user first; never decide for them. Revoking profile_storage makes all their profiles private. Granting after an earlier decision needs replaces: the id of the latest one.',
      inputSchema: z.object({
        purpose: z.enum(PURPOSES),
        granted: z.boolean(),
        replaces: z.number().int().optional().describe('Id of the latest decision for this purpose, from account_get.'),
      }),
      annotations: { idempotentHint: true },
    },
    ({ purpose, granted, replaces }) => reply(() => accounts.recordConsent(subject, purpose, granted, replaces)),
  );

  server.registerTool(
    'account_export',
    { description: 'Export all data applysmith stores about your account, as JSON.' },
    () => reply(() => accounts.export(subject)),
  );

  server.registerTool(
    'account_delete',
    {
      description: 'Permanently delete your applysmith data, including profiles you registered as a recruiter. Cannot be undone. Your login account is not deleted. Ask the user to confirm first.',
      inputSchema: z.object({ confirm: z.literal('DELETE').describe('Must be exactly DELETE.') }),
      annotations: { destructiveHint: true },
    },
    () => reply(async () => {
      await accounts.delete(subject);
      return { deleted: true };
    }),
  );
}
