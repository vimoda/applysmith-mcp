import { CallerSafeError } from '../../domain/errors.ts';
import { oneLine } from '../../log.ts';

const content = (text: string) => [{ type: 'text' as const, text }];

function hideInternalError(service: string, error: Error) {
  console.error(`${service} tool failed: ${oneLine(error.message)}`);
  return { content: content(`The ${service} service is unavailable. Try again later.`), isError: true };
}

export const replyFor = (service: 'account' | 'profile') => async (work: () => Promise<object>) => {
  try {
    const data = (await work()) as Record<string, unknown>;
    return { content: content(JSON.stringify(data)), structuredContent: data };
  } catch (error) {
    if (error instanceof CallerSafeError) return { content: content(error.message), isError: true };
    return hideInternalError(service, error as Error);
  }
};
