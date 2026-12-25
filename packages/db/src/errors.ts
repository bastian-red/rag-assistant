/**
 * Classifying a database error, however the write was made.
 *
 * Pure functions over an error shape, so they are unit tested here without a
 * database. The constraints themselves are exercised by the integration lane,
 * which has one.
 */
import {
  PG_CHECK_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  PRISMA_NOT_FOUND,
} from './constraints';

/**
 * The Postgres error behind a Prisma one.
 *
 * Prisma reports a code of its own (`P2002` for a unique violation, `P2003` for a
 * foreign key, `P2039` for a CHECK, `P2010` for any of them from raw SQL) and keeps
 * the driver's error under `meta`. A guard keyed on the wrong one type-checks and
 * never fires, and a taken email answers 500 instead of 409.
 *
 * Structural rather than `instanceof PrismaClientKnownRequestError`: that check is
 * false for an identical error from a second copy of the client.
 */
function pgError(error: unknown): { code?: string; message: string } {
  const e = error as {
    code?: string;
    message?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } } };
  } | null;
  const driver = e?.meta?.driverAdapterError?.cause;
  return {
    code: driver?.originalCode ?? e?.code,
    message: driver?.originalMessage ?? e?.message ?? '',
  };
}

/** Postgres puts the constraint's name in double quotes, so no name matches inside another. */
function violates(error: unknown, sqlState: string, constraint?: string): boolean {
  const e = pgError(error);
  return e.code === sqlState && (constraint === undefined || e.message.includes(`"${constraint}"`));
}

export function isUniqueViolation(error: unknown): boolean {
  return violates(error, PG_UNIQUE_VIOLATION);
}

/** Whether this error is THAT unique index. The one function a catch block should use. */
export function violatedUniqueIndex(error: unknown, name: string): boolean {
  return violates(error, PG_UNIQUE_VIOLATION, name);
}

export function isCheckViolation(error: unknown, name?: string): boolean {
  return violates(error, PG_CHECK_VIOLATION, name);
}

export function isForeignKeyViolation(error: unknown, name?: string): boolean {
  return violates(error, PG_FOREIGN_KEY_VIOLATION, name);
}

export function isNotFound(error: unknown): boolean {
  return pgError(error).code === PRISMA_NOT_FOUND;
}

/**
 * A database error in one line that is safe to log, or null when the error is not
 * from the database client.
 *
 * Prisma's own error cannot be logged. Postgres puts the whole failing row in its
 * detail ("Failing row contains (...)") and the rejected value in some messages, and
 * a validation error prints every argument, so any of them can hold a passage of
 * somebody's document. Codes, model and constraint say what to look at.
 */
export function databaseErrorSummary(error: unknown): string | null {
  if (!(error instanceof Error) || !/^(?:PrismaClient|DriverAdapterError)/u.test(error.name))
    return null;
  const { code, meta } = error as {
    code?: string;
    meta?: {
      modelName?: string;
      driverAdapterError?: { cause?: { kind?: string; originalCode?: string } };
    };
  };
  const cause = meta?.driverAdapterError?.cause;
  // Class 23 is the one whose message names a constraint and never quotes a value.
  const constraint = cause?.originalCode?.startsWith('23')
    ? /constraint "([a-z0-9_]+)"/u.exec(pgError(error).message)?.[1]
    : undefined;
  const parts = {
    code,
    kind: cause?.kind,
    sqlstate: cause?.originalCode,
    model: meta?.modelName,
    constraint,
  };
  const known = Object.entries(parts).filter(([, value]) => value !== undefined);
  return [error.name, ...known.map(([key, value]) => `${key}=${String(value)}`)].join(' ');
}

/**
 * What to hand to `console.error`. A database error, or one that wraps it, becomes
 * its summary and the stack frames; anything else is returned as it came.
 */
export function loggableError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const summary = databaseErrorSummary(error);
  if (summary !== null) {
    // Prisma's message comes before the frames, and it can have lines of its own.
    const frames = (error.stack ?? '').replace(error.message, '').split('\n');
    return [summary, ...frames.filter((line) => /^ {4}at \S/u.test(line))].join('\n');
  }
  const cause = loggableError(error.cause);
  return cause === error.cause
    ? error
    : `${error.stack ?? error.message}\ncaused by ${String(cause)}`;
}
