import { UserError } from './errors.ts';
import type { Review } from './profile.ts';

export const ROLES = ['candidate', 'recruiter'] as const;
export type Role = (typeof ROLES)[number];

export const PURPOSES = ['profile_storage'] as const;
export type Purpose = (typeof PURPOSES)[number];

/** Version of the privacy text a decision refers to. The text itself still needs legal review. */
export const POLICY_VERSION = '2026-12-draft';

export interface Consent {
  id: number;
  purpose: Purpose;
  policyVersion: string;
  granted: boolean;
  recordedAt: string;
}

export interface Account {
  id: string;
  roles: Role[];
  consents: Partial<Record<Purpose, Omit<Consent, 'purpose'>>>;
}

export interface AccountExport {
  account: { id: string; roles: Role[]; createdAt: string };
  consents: Consent[];
  reviews: Review[];
  profiles: { id: string; kind: string; visibility: string; data: unknown; createdAt: string }[];
}

export class OutdatedConsent extends UserError {
  constructor(latest: Consent) {
    super(
      `The latest ${latest.purpose} decision is ${latest.granted ? 'granted' : 'revoked'} (id ${latest.id}). ` +
        `To grant it again, ask the user and send replaces: ${latest.id}.`,
    );
  }
}

/**
 * Whether a requested decision must be recorded. Revoking always applies. Granting over an earlier
 * decision must name it, so a request that arrives late cannot undo what the user decided since.
 */
export function needsRecord(latest: Consent | undefined, granted: boolean, replaces?: number): boolean {
  if (!latest) return true;
  if (latest.granted === granted && latest.policyVersion === POLICY_VERSION) return false;
  if (granted && replaces !== latest.id) throw new OutdatedConsent(latest);
  return true;
}

/** Every operation acts for one subject and creates the account on first use. */
export interface AccountRepository {
  get(subject: string): Promise<Account>;
  setRoles(subject: string, roles: Role[]): Promise<Account>;
  recordConsent(subject: string, purpose: Purpose, granted: boolean, replaces?: number): Promise<Account>;
  export(subject: string): Promise<AccountExport>;
  delete(subject: string): Promise<void>;
}
