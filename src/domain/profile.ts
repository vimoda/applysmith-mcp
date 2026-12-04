import * as z from 'zod/v4';
import { UserError } from './errors.ts';

// Based on JSON Resume. Photo, age, gender, marital status and nationality are deliberately absent.
const text = (max: number) => z.string().trim().min(1).max(max);
const date = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/, 'use YYYY, YYYY-MM or YYYY-MM-DD');
const url = z.url({ protocol: /^https?$/ }).max(500);
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).optional();

export const profileSchema = z.strictObject({
  basics: z.strictObject({
    name: text(200),
    label: text(220).optional().describe('Headline'),
    summary: text(5000).optional().describe('About'),
    email: z.email().max(200).optional(),
    phone: text(50).optional(),
    url: url.optional(),
    location: text(200).optional(),
  }),
  work: list(
    z.strictObject({
      name: text(200).describe('Company'),
      position: text(200),
      location: text(200).optional(),
      startDate: date.optional(),
      endDate: date.optional().describe('Omit for a current position'),
      summary: text(5000).optional(),
      highlights: list(text(500), 20).describe('Achievements'),
    }),
    60,
  ),
  education: list(
    z.strictObject({ institution: text(200), studyType: text(200).optional(), area: text(200).optional(), startDate: date.optional(), endDate: date.optional(), summary: text(2000).optional() }),
    30,
  ),
  skills: list(z.strictObject({ name: text(100) }), 200),
  certificates: list(z.strictObject({ name: text(200), issuer: text(200).optional(), url: url.optional(), date: date.optional() }), 100),
  languages: list(z.strictObject({ language: text(100), fluency: text(100).optional() }), 40),
});

export type Profile = z.infer<typeof profileSchema>;
export type ProfileDraft = Partial<Omit<Profile, 'basics'>> & { basics?: Partial<Profile['basics']> };

export interface Proposal {
  section: string;
  current: string;
  proposed: string;
}

export interface Review {
  rubricVersion: string;
  proposals: Proposal[];
  createdAt: string;
}

export interface StoredProfile {
  profile: Profile;
  visibility: string;
  updatedAt: string;
}

export class ConsentRequired extends UserError {
  constructor() {
    super('Storing a profile needs consent. Ask the user, then call account_consent with purpose profile_storage and granted true.');
  }
}

export class NoProfile extends UserError {
  constructor() {
    super('There is no saved profile yet. Save one with profile_save first.');
  }
}

/** The caller's own profile. Every operation acts for one subject. */
export interface ProfileRepository {
  get(subject: string): Promise<StoredProfile | null>;
  save(subject: string, profile: Profile): Promise<StoredProfile>;
  delete(subject: string): Promise<boolean>;
  saveReview(subject: string, rubricVersion: string, proposals: Proposal[]): Promise<Review>;
  latestReview(subject: string): Promise<Review | null>;
}

const ENTRY_KEYS = {
  work: ['name', 'position', 'startDate'],
  education: ['institution', 'studyType'],
  skills: ['name'],
  certificates: ['name'],
  languages: ['language'],
} as const;

/** What an import would change, for the sections it brought. Fields the import lacks are not removals. */
export function diffProfile(saved: ProfileDraft | null, imported: ProfileDraft) {
  const differences: Record<string, unknown> = {};
  if (imported.basics) {
    const before: Record<string, unknown> = saved?.basics ?? {};
    differences.basics = Object.entries(imported.basics)
      .filter(([field, value]) => before[field] !== value)
      .map(([field, value]) => ({ field, saved: before[field] ?? null, imported: value }));
  }
  for (const [section, keys] of Object.entries(ENTRY_KEYS)) {
    const incoming = imported[section as keyof typeof ENTRY_KEYS] as Record<string, unknown>[] | undefined;
    if (!incoming) continue;
    const existing = (saved?.[section as keyof typeof ENTRY_KEYS] ?? []) as Record<string, unknown>[];
    const identity = (entry: Record<string, unknown>) => keys.map((key) => String(entry[key] ?? '').toLowerCase()).join('|');
    const before = new Map(existing.map((entry) => [identity(entry), entry]));
    const after = new Set(incoming.map(identity));
    differences[section] = {
      added: incoming.filter((entry) => !before.has(identity(entry))),
      removed: existing.filter((entry) => !after.has(identity(entry))),
      changed: incoming.flatMap((entry) => {
        const old = before.get(identity(entry));
        const differs = old && Object.entries(entry).some(([key, value]) => !(keys as readonly string[]).includes(key) && old[key] !== value);
        return differs ? [{ saved: old, imported: entry }] : [];
      }),
    };
  }
  return differences;
}
