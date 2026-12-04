import { expect, test } from 'vitest';
import { importLinkedInFiles, parseCsv } from '../src/domain/linkedin-csv.ts';
import { diffProfile } from '../src/domain/profile.ts';

test('parses quotes, commas, newlines, CRLF and a byte order mark', () => {
  expect(parseCsv('﻿Name,Note\r\n"a, b","line 1\nline ""2"""\r\n\r\n')).toEqual([['Name', 'Note'], ['a, b', 'line 1\nline "2"']]);
});

test('maps every allowed file and drops columns the model does not have', () => {
  const { profile, warnings } = importLinkedInFiles([
    { file: 'Profile.csv', content: 'First Name,Last Name,Headline,Summary,Geo Location,Birth Date,Address\nAda,Lovelace,Engineer,Builds engines,London,Dec 10,Some street' },
    { file: 'Positions.csv', content: 'Company Name,Title,Description,Location,Started On,Finished On\nAcme,Dev,Did things,Remote,Jan 2020,' },
    { file: 'Education.csv', content: 'School Name,Degree Name,Start Date,End Date\nUni,BSc,2012,2016' },
    { file: 'Skills.csv', content: 'Name\nTypeScript\nSQL' },
    { file: 'Certifications.csv', content: 'Name,Url,Authority,Started On\nCert,https://example.test/c,Board,Mar 2021' },
    { file: 'Languages.csv', content: 'Name,Proficiency\nSpanish,Native' },
  ]);

  expect(profile).toEqual({
    basics: { name: 'Ada Lovelace', label: 'Engineer', summary: 'Builds engines', location: 'London' },
    work: [{ name: 'Acme', position: 'Dev', summary: 'Did things', location: 'Remote', startDate: '2020-01' }],
    education: [{ institution: 'Uni', studyType: 'BSc', startDate: '2012', endDate: '2016' }],
    skills: [{ name: 'TypeScript' }, { name: 'SQL' }],
    certificates: [{ name: 'Cert', url: 'https://example.test/c', issuer: 'Board', date: '2021-03' }],
    languages: [{ language: 'Spanish', fluency: 'Native' }],
  });
  expect(JSON.stringify(profile)).not.toContain('Some street');
  expect(warnings).toEqual([]);
});

test('an unreadable date is dropped with a warning, and rows without the key field are skipped', () => {
  const { profile, warnings } = importLinkedInFiles([{ file: 'Positions.csv', content: 'Company Name,Title,Started On\nAcme,Dev,sometime\n,Ghost,2020' }]);
  expect(profile.work).toEqual([{ name: 'Acme', position: 'Dev' }]);
  expect(warnings).toHaveLength(2);
});

test('a file with the wrong columns is rejected without echoing its rows', () => {
  const run = () => importLinkedInFiles([{ file: 'Skills.csv', content: 'CONVERSATION ID,CONTENT\n1,secret message' }]);
  expect(run).toThrow('Skills.csv');
  expect(run).not.toThrow('secret');
});

test('differences list added, removed and changed entries of imported sections only', () => {
  const saved = { basics: { name: 'Ada', label: 'Old' }, skills: [{ name: 'SQL' }, { name: 'COBOL' }], languages: [{ language: 'English' }] };
  expect(diffProfile(saved, { basics: { name: 'Ada', label: 'New' }, skills: [{ name: 'sql' }, { name: 'Go' }] })).toEqual({
    basics: [{ field: 'label', saved: 'Old', imported: 'New' }],
    skills: { added: [{ name: 'Go' }], removed: [{ name: 'COBOL' }], changed: [] },
  });
});

test.each([
  ['too many columns', ','.repeat(20_000) + 'Company Name,Title\n' + 'x\n'.repeat(80_000), 'columns'],
  ['too many rows', 'Company Name,Title\n' + 'x\n'.repeat(99_000), 'rows'],
])('a file with %s is rejected quickly', (_name, content, word) => {
  const started = Date.now();
  expect(() => importLinkedInFiles([{ file: 'Positions.csv', content }])).toThrow(word);
  expect(Date.now() - started).toBeLessThan(1000);
});

test('warnings are capped and the rest are counted', () => {
  const { warnings } = importLinkedInFiles([{ file: 'Positions.csv', content: 'Company Name,Title\n' + 'x\n'.repeat(900) }]);
  expect(warnings).toHaveLength(21);
  expect(warnings.at(-1)).toContain('880 more');
});

test('the same file twice is rejected instead of silently replacing the first', () => {
  const file = { file: 'Skills.csv' as const, content: 'Name\nGo' };
  expect(() => importLinkedInFiles([file, { ...file, content: 'Name\nSQL' }])).toThrow('more than once');
});
