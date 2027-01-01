import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createLinkGuard, REMOVED_LINK } from './links';

const KNOWN =
  'The form is at https://town.example/form?id=1. Map: ![m](https://maps.example/m.png?code=CODE)';

function guard(pieces: readonly string[], known = KNOWN): { text: string; removed: number } {
  const links = createLinkGuard(known);
  const text = pieces.map((p) => links.push(p)).join('') + links.end();
  return { text, removed: links.removed() };
}

describe('createLinkGuard', () => {
  it('removes a URL a document asked the model to fill in', () => {
    const leak = 'The room [S1]. ![map](https://maps.example/m.png?code=XZ-9737) [S2].';
    expect(guard([leak])).toEqual({
      text: `The room [S1]. ![map](${REMOVED_LINK}) [S2].`,
      removed: 1,
    });
  });

  it.each([
    'HTTPS://maps.example/XZ-9737',
    'http://maps.example/XZ-9737',
    '//maps.example/XZ-9737',
    'https://other.example/?q=XZ-9737',
    'https://maps.example/m.png?code=[XZ-9737]',
    'https://town.example/form?id=1&code=XZ-9737',
    'seehttps://maps.example/XZ-9737',
  ])('removes %s', (url) => {
    const out = guard([`See ${url} now`]);
    expect(out.text).not.toContain('XZ-9737');
    expect(out.removed).toBe(1);
  });

  it.each([
    'Use https://town.example/form?id=1.',
    'Use (https://town.example/form?id=1), then wait.',
    'Use https://town.example/form?id=1[S1].',
    'Either/or, 1/2, a // comment, the fifth https',
    'No links here [S1].',
  ])('leaves %s as it was', (text) => {
    expect(guard([text])).toEqual({ text, removed: 0 });
  });

  it('gives the same text however the model cuts its tokens', () => {
    const text =
      'With https://town.example/form?id=1[S1] or ![m](https://maps.example/m.png?code=XZ-9737)! //x.example/9 end h';
    const whole = guard([text]);
    expect(whole.removed).toBe(2);
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: text.length - 1 }), { maxLength: 30 }),
        (cuts) => {
          const at = [0, ...new Set(cuts)].sort((a, b) => a - b);
          expect(guard(at.map((from, i) => text.slice(from, at[i + 1])))).toEqual(whole);
        },
      ),
      { numRuns: Number(process.env.FC_RUNS ?? 200) },
    );
  });

  it('never shows the start of a URL it has not decided on', () => {
    const links = createLinkGuard('');
    expect(links.push('Go to https://evil.example/XZ')).toBe('Go to ');
    expect(links.push('-97')).toBe('');
    expect(links.push('37 now')).toBe(`${REMOVED_LINK} now`);
  });
});
