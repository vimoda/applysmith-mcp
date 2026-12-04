import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { oneLine } from '../log.ts';

const FAULTS_OF_THE_TOKEN_ITSELF = [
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
  audience?: string;
}

export interface Identity {
  subject: string;
  scopes: string[];
}

export type VerifyToken = (authorization: string | undefined) => Promise<Identity | null>;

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
      if (!FAULTS_OF_THE_TOKEN_ITSELF.some((fault) => error instanceof fault)) throw new KeysUnavailable(`signing keys unavailable: ${message}`);
      console.error(`token rejected: ${oneLine(message)}`);
      return null;
    }
  };
}
