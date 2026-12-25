import { describe, expect, it } from 'vitest';

import {
  CHUNK_EMBEDDING_NONZERO,
  CHUNK_ORD_UNIQUE,
  CHUNK_SPAN,
  DOCUMENT_COLLECTION_SAME_OWNER,
  CHUNK_DOCUMENT_SAME_OWNER,
  UNIQUE_INDEXES,
  USER_EMAIL_UNIQUE,
} from './constraints';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isNotFound,
  isUniqueViolation,
  violatedUniqueIndex,
} from './errors';

/**
 * The fields the predicates read, copied from real errors: each constraint was
 * broken against a real Postgres, through the typed client and through raw SQL
 * (every chunk write). Prisma's own code differs between the two; the Postgres
 * error does not.
 */
const prismaError = (code: string, originalCode: string, originalMessage: string) => ({
  code,
  message: 'Invalid `prisma.user.create()` invocation',
  meta: { driverAdapterError: { cause: { originalCode, originalMessage } } },
});

const unique = (code: string, index: string) =>
  prismaError(code, '23505', `duplicate key value violates unique constraint "${index}"`);

const check = (code: string, constraint: string) =>
  prismaError(
    code,
    '23514',
    `new row for relation "chunks" violates check constraint "${constraint}"`,
  );

const foreignKey = (code: string, constraint: string) =>
  prismaError(
    code,
    '23503',
    `insert or update on table "chunks" violates foreign key constraint "${constraint}"`,
  );

const NOT_FOUND = {
  code: 'P2025',
  message: 'An operation failed because it depends on one or more records that were required',
  meta: { modelName: 'User', operation: 'an update' },
};

/** A vector of the wrong width: a database error that is none of the violations. */
const WRONG_WIDTH = prismaError('P2010', '22000', 'expected 1024 dimensions, not 2');

describe.each([
  ['the typed client', 'P2002', 'P2039', 'P2003'],
  ['raw SQL', 'P2010', 'P2010', 'P2010'],
])('an error from %s', (_from, uniqueCode, checkCode, foreignKeyCode) => {
  it.each(Object.values(UNIQUE_INDEXES))('names the unique index %s', (name) => {
    expect(isUniqueViolation(unique(uniqueCode, name))).toBe(true);
    expect(violatedUniqueIndex(unique(uniqueCode, name), name)).toBe(true);
  });

  it('does not match a different unique index, or a longer name', () => {
    const taken = unique(uniqueCode, USER_EMAIL_UNIQUE);
    expect(violatedUniqueIndex(taken, CHUNK_ORD_UNIQUE)).toBe(false);
    const longer = unique(uniqueCode, `${CHUNK_ORD_UNIQUE}2`);
    expect(violatedUniqueIndex(longer, CHUNK_ORD_UNIQUE)).toBe(false);
  });

  it('is a CHECK violation, and only the one it names', () => {
    const error = check(checkCode, CHUNK_EMBEDDING_NONZERO);
    expect(isCheckViolation(error)).toBe(true);
    expect(isCheckViolation(error, CHUNK_EMBEDDING_NONZERO)).toBe(true);
    expect(isCheckViolation(error, CHUNK_SPAN)).toBe(false);
    expect(isUniqueViolation(error)).toBe(false);
  });

  it('is a foreign key violation, and only the one it names', () => {
    const error = foreignKey(foreignKeyCode, CHUNK_DOCUMENT_SAME_OWNER);
    expect(isForeignKeyViolation(error)).toBe(true);
    expect(isForeignKeyViolation(error, CHUNK_DOCUMENT_SAME_OWNER)).toBe(true);
    expect(isForeignKeyViolation(error, DOCUMENT_COLLECTION_SAME_OWNER)).toBe(false);
    expect(isUniqueViolation(error)).toBe(false);
    expect(isCheckViolation(error)).toBe(false);
  });
});

describe('isNotFound', () => {
  it('is P2025 and nothing else', () => {
    expect(isNotFound(NOT_FOUND)).toBe(true);
    expect(isNotFound(unique('P2002', USER_EMAIL_UNIQUE))).toBe(false);
  });
});

describe('nothing here matches, or throws on, anything else', () => {
  it.each([
    [null],
    [undefined],
    ['text'],
    [{}],
    [new Error('connect ECONNREFUSED')],
    [WRONG_WIDTH],
  ])('says no to %s', (value) => {
    expect(isUniqueViolation(value)).toBe(false);
    expect(violatedUniqueIndex(value, USER_EMAIL_UNIQUE)).toBe(false);
    expect(isCheckViolation(value)).toBe(false);
    expect(isForeignKeyViolation(value)).toBe(false);
    expect(isNotFound(value)).toBe(false);
  });
});
