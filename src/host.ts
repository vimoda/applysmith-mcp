const HOST = /^([A-Za-z0-9._-]+|\[[0-9a-fA-F:]+\])(:\d+)?$/;

/** The name in a Host header or allowlist entry, lowercased and without port. */
export const hostName = (value = ''): string | undefined => HOST.exec(value)?.[1]?.toLowerCase();
