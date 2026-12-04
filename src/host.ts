const HOST = /^([A-Za-z0-9._-]+|\[[0-9a-fA-F:]+\])(:\d+)?$/;

export const hostName = (value = ''): string | undefined => HOST.exec(value)?.[1]?.toLowerCase();
