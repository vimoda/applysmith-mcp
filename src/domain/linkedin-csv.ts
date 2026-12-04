import { UserError } from './errors.ts';
import type { ProfileDraft } from './profile.ts';

export const FILES = ['Profile.csv', 'Positions.csv', 'Education.csv', 'Skills.csv', 'Certifications.csv', 'Languages.csv'] as const;
export type FileName = (typeof FILES)[number];

// Far above what a profile can hold, low enough that one request cannot stall the server.
const MAX_COLUMNS = 100;
const MAX_ROWS = 1000;
const MAX_WARNINGS = 20;

export function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = content.replace(/^﻿/, '');
  const endRow = () => {
    row.push(field);
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    field = '';
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[i + 1] === '"') field += source[++i];
      else quoted = false;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') field += char;
  }
  endRow();
  return rows;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function toDate(value: string): string | undefined {
  if (/^\d{4}$/.test(value)) return value;
  const match = /^([A-Za-z]{3})[a-z]* (\d{4})$/.exec(value);
  const month = match ? MONTHS.indexOf(match[1].toLowerCase()) : -1;
  return month < 0 ? undefined : `${match![2]}-${String(month + 1).padStart(2, '0')}`;
}

type Row = (column: string) => string | undefined;
type Entry = Record<string, string | undefined>;

// ASSUMPTION: column names have not been checked against a real export. Only listed columns are read.
const SOURCES: Record<FileName, { required: string[]; section: string; map: (row: Row, date: (column: string) => string | undefined) => Entry }> = {
  'Profile.csv': {
    required: ['First Name', 'Last Name'],
    section: 'basics',
    map: (row) => ({ name: [row('First Name'), row('Last Name')].filter(Boolean).join(' ') || undefined, label: row('Headline'), summary: row('Summary'), location: row('Geo Location') }),
  },
  'Positions.csv': {
    required: ['Company Name', 'Title'],
    section: 'work',
    map: (row, date) => ({ name: row('Company Name'), position: row('Title'), summary: row('Description'), location: row('Location'), startDate: date('Started On'), endDate: date('Finished On') }),
  },
  'Education.csv': {
    required: ['School Name'],
    section: 'education',
    map: (row, date) => ({ institution: row('School Name'), studyType: row('Degree Name'), summary: row('Notes'), startDate: date('Start Date'), endDate: date('End Date') }),
  },
  'Skills.csv': { required: ['Name'], section: 'skills', map: (row) => ({ name: row('Name') }) },
  'Certifications.csv': {
    required: ['Name'],
    section: 'certificates',
    map: (row, date) => ({ name: row('Name'), url: row('Url'), issuer: row('Authority'), date: date('Started On') }),
  },
  'Languages.csv': { required: ['Name'], section: 'languages', map: (row) => ({ language: row('Name'), fluency: row('Proficiency') }) },
};

const KEY_FIELDS: Record<string, string[]> = { basics: ['name'], work: ['name', 'position'], education: ['institution'], skills: ['name'], certificates: ['name'], languages: ['language'] };

/** Turn pasted export files into a draft. Nothing here stores anything, and messages never quote rows. */
export function importLinkedInFile(file: FileName, content: string, draft: ProfileDraft, warnings: string[]): void {
  const { required, section, map } = SOURCES[file];
  if (section in draft) throw new UserError(`${file} was sent more than once. Send each file one time.`);
  const [header = [], ...rows] = parseCsv(content);
  const columns = header.map((name) => name.trim());
  if (columns.length > MAX_COLUMNS) throw new UserError(`${file} has more than ${MAX_COLUMNS} columns.`);
  if (rows.length > MAX_ROWS) throw new UserError(`${file} has more than ${MAX_ROWS} rows.`);
  const missing = required.filter((name) => !columns.includes(name));
  if (missing.length) throw new UserError(`${file} does not have the expected columns: missing ${missing.join(', ')}.`);

  const entries: Entry[] = [];
  rows.forEach((values, index) => {
    const row: Row = (column) => values[columns.indexOf(column)]?.trim() || undefined;
    const date = (column: string) => {
      const raw = row(column);
      const parsed = raw && toDate(raw);
      if (raw && !parsed) warnings.push(`${file} row ${index + 1}: unreadable date in ${column}, left empty.`);
      return parsed || undefined;
    };
    const entry = Object.fromEntries(Object.entries(map(row, date)).filter(([, value]) => value !== undefined));
    if (KEY_FIELDS[section].every((key) => entry[key])) entries.push(entry);
    else warnings.push(`${file} row ${index + 1}: skipped, missing ${KEY_FIELDS[section].join(' or ')}.`);
  });

  Object.assign(draft, { [section]: section === 'basics' ? entries[0] : entries });
}

export function capWarnings(warnings: string[]): string[] {
  const extra = warnings.length - MAX_WARNINGS;
  return extra > 0 ? [...warnings.slice(0, MAX_WARNINGS), `${extra} more warnings not shown.`] : warnings;
}

export function importLinkedInFiles(files: { file: FileName; content: string }[]) {
  const profile: ProfileDraft = {};
  const warnings: string[] = [];
  for (const { file, content } of files) importLinkedInFile(file, content, profile, warnings);
  return { profile, warnings: capWarnings(warnings) };
}
