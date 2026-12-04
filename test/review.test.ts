import { expect, test } from 'vitest';
import { findIssues } from '../src/domain/review.ts';

const codes = (profile: Parameters<typeof findIssues>[0]) => findIssues(profile).map((f) => `${f.section}:${f.code}`);

test('reports empty and short sections', () => {
  expect(codes({ basics: { name: 'A' } })).toEqual(['headline:empty', 'about:empty', 'experience:empty', 'education:empty', 'skills:empty', 'languages:empty']);
  expect(codes({ basics: { name: 'A', label: 'Dev', summary: 'Short' }, skills: [{ name: 'x' }] })).toEqual(expect.arrayContaining(['headline:short', 'about:short', 'skills:short']));
});

test('reports positions without achievements and gaps over six months', () => {
  const work = [
    { name: 'B', position: 'Dev', startDate: '2022-01', highlights: ['Shipped'] },
    { name: 'A', position: 'Dev', startDate: '2019-01', endDate: '2020-12' },
  ];
  expect(codes({ basics: { name: 'A' }, work })).toEqual(expect.arrayContaining(['experience:no_achievements', 'experience:gap']));
});

test('overlapping or adjacent positions are not gaps', () => {
  const work = [
    { name: 'A', position: 'Dev', startDate: '2015-01', endDate: '2022-01', highlights: ['x'] },
    { name: 'B', position: 'Side', startDate: '2016-01', endDate: '2016-06', highlights: ['x'] },
    { name: 'C', position: 'Dev', startDate: '2022-04', highlights: ['x'] },
  ];
  expect(codes({ basics: { name: 'A' }, work })).not.toContain('experience:gap');
});

test.each([
  [[['2015-01', '2016-01'], ['2016', '2020'], ['2020-02', undefined]], false],
  [[['2015-01', '2016-01'], ['2016', undefined]], false],
  [[['2010', '2012'], ['2015', undefined]], true],
] as [[string, string | undefined][], boolean][])('years without a month count as the widest coverage: %j', (dates, gap) => {
  const work = dates.map(([startDate, endDate]) => ({ name: 'n', position: 'p', startDate, endDate, highlights: ['x'] }));
  expect(codes({ basics: { name: 'A' }, work }).includes('experience:gap')).toBe(gap);
});
