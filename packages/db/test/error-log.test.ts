/**
 * What a real failed write puts in a log. A document's text must never be in it,
 * wherever Postgres or Prisma put the text in the error.
 */
import { inspect } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DOCUMENT_MIME } from '../src/constraints';
import { databaseErrorSummary, loggableError } from '../src/errors';
import { db, documentData, newCollection, newUser, refused, removeCreatedUsers } from './support';

const PASSAGE = 'The lease ends in March.';

let document: ReturnType<typeof documentData>;
beforeAll(async () => {
  const owner = await newUser();
  document = documentData(owner, await newCollection(owner), { title: PASSAGE });
});
afterAll(async () => {
  await removeCreatedUsers();
  await db.$disconnect();
});

describe('a failed write, logged', () => {
  it.each([
    [
      'a CHECK, whose detail is the whole row',
      () => db.document.create({ data: { ...document, mime: 'text/html' } }),
      `code=P2039 kind=postgres sqlstate=23514 model=Document constraint=${DOCUMENT_MIME}`,
    ],
    [
      'a bad value, which Postgres quotes',
      () => db.$queryRaw`SELECT ${PASSAGE}::int`,
      'code=P2010 kind=InvalidInputValue sqlstate=22P02',
    ],
    [
      'a wrong argument, where Prisma prints all of them',
      () => db.document.create({ data: { ...document, nonsense: 1 } as typeof document }),
      '',
    ],
  ])('%s', async (_what, write, says) => {
    const printed: unknown[] = [];
    const spies = (['error', 'warn', 'log'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...line) => void printed.push(line)),
    );
    const error = await refused(write());
    for (const spy of spies) spy.mockRestore();

    // The error itself holds the text; neither the client nor the log line does.
    expect(inspect(error, { depth: null })).toContain(PASSAGE);
    expect(inspect(printed, { depth: null })).not.toContain(PASSAGE);
    const logged = inspect(loggableError(error), { depth: null });
    expect(logged).not.toContain(PASSAGE);
    expect(logged).toMatch(/error-log\.test\.ts/u);
    expect(databaseErrorSummary(error)).toContain(says);

    const wrapped = inspect(loggableError(new Error('while saving', { cause: error })));
    expect(wrapped).toContain('while saving');
    expect(wrapped).toContain(says);
    expect(wrapped).not.toContain(PASSAGE);
  });

  it('leaves any other error as it is', () => {
    const error = new Error('boom', { cause: new Error('inner') });
    expect(loggableError(error)).toBe(error);
    expect(loggableError('text')).toBe('text');
    expect(databaseErrorSummary(error)).toBeNull();
  });
});
