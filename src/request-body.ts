import type { IncomingMessage } from 'node:http';

// Room for large legitimate calls, such as a long non-Latin profile sent as \u escapes. A profile
// with every field at its maximum fits only when sent as UTF-8.
const MAX_BYTES = 6_000_000;
// Repeated in every progress notification, so a long one multiplies the response.
const MAX_PROGRESS_TOKEN = 200;
const MAX_ARRAY = 200;
const MAX_VALUES = 10_000;

export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Bound what reaches schema validation and the tools. Validators report every bad item, and a
 * JSON-RPC batch multiplies responses, so one small request could otherwise cost gigabytes.
 */
export async function readMessage(req: IncomingMessage): Promise<unknown> {
  const tooLarge = () => new Refused(413, `The request is larger than ${MAX_BYTES} bytes.`);
  if (Number(req.headers['content-length']) > MAX_BYTES) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BYTES) throw tooLarge();
    chunks.push(chunk as Buffer);
  }

  let message: unknown;
  try {
    message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Refused(400, 'The request is not valid JSON.');
  }
  if (Array.isArray(message)) throw new Refused(400, 'Batch requests are not supported.');
  const token = (message as any)?.params?._meta?.progressToken;
  if (typeof token === 'string' && token.length > MAX_PROGRESS_TOKEN) {
    throw new Refused(400, `The progress token is limited to ${MAX_PROGRESS_TOKEN} characters.`);
  }

  const pending: unknown[] = [message];
  let values = 0;
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== 'object' || value === null) continue;
    if (Array.isArray(value) && value.length > MAX_ARRAY) throw new Refused(400, `Lists are limited to ${MAX_ARRAY} items.`);
    const children = Object.values(value);
    values += children.length;
    if (values > MAX_VALUES) throw new Refused(400, `The request holds more than ${MAX_VALUES} values.`);
    for (const child of children) pending.push(child);
  }
  return message;
}
