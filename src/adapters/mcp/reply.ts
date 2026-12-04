import { UserError } from '../../domain/errors.ts';
import { oneLine } from '../../log.ts';

const content = (text: string) => [{ type: 'text' as const, text }];

/** Run a tool body. Only errors meant for the caller are returned; others can carry internal details. */
export const replyFor = (service: 'account' | 'profile') => async (work: () => Promise<object>) => {
  try {
    const data = (await work()) as Record<string, unknown>;
    return { content: content(JSON.stringify(data)), structuredContent: data };
  } catch (error) {
    if (error instanceof UserError) return { content: content(error.message), isError: true };
    console.error(`${service} tool failed: ${oneLine((error as Error).message)}`);
    return { content: content(`The ${service} service is unavailable. Try again later.`), isError: true };
  }
};
