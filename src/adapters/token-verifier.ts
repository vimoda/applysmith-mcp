import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { oneLine } from '../log.ts';

// Failures that say something about the token. Anything else means we could not check it.
const TOKEN_FAULTS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
];

export class KeysUnavailable extends Error {}

export interface AuthConfig {
  issuer: string;
  jwksUrl: string;
  scope: string;
  /** When set, the token must be issued for it. */
  audience?: string;
}

export interface Identity {
  subject: string;
  scopes: string[];
}

export type VerifyToken = (authorization: string | undefined) => Promise<Identity | null>;

/**
 * The server checks every token itself instead of trusting the network in front of it.
 * Resolves to null for a bad token and throws KeysUnavailable when it cannot be checked.
 */
export function createTokenVerifier({ issuer, jwksUrl, scope, audience }: AuthConfig): VerifyToken {
  const keys = createRemoteJWKSet(new URL(jwksUrl));

  return async (authorization) => {
    const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['sub', 'exp'] });
      const claim = payload.scope ?? payload.scp;
      const scopes = Array.isArray(claim) ? claim.filter((s) => typeof s === 'string') : typeof claim === 'string' ? claim.split(' ') : [];
      if (typeof payload.sub !== 'string' || !payload.sub.trim() || !scopes.includes(scope)) return null;
      return { subject: payload.sub, scopes };
    } catch (error) {
      const { message } = error as Error;
      if (!TOKEN_FAULTS.some((fault) => error instanceof fault)) throw new KeysUnavailable(`signing keys unavailable: ${message}`);
      console.error(`token rejected: ${oneLine(message)}`);
      return null;
    }
  };
}
