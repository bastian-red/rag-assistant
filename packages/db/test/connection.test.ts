/**
 * What the `pg` driver under Prisma does differently from Prisma's own engine, and
 * nothing else in this lane would notice.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPrismaClient, type PrismaClient } from '../src/client';
import { db, removeCreatedUsers } from './support';

const url = new URL(process.env.DATABASE_URL!);
const database = url.pathname.slice(1);

/** Run `body` with a client of its own, so it opens new connections. */
async function withClient<T>(
  params: Record<string, string>,
  body: (client: PrismaClient) => Promise<T>,
): Promise<T> {
  const own = new URL(url);
  for (const [name, value] of Object.entries(params)) own.searchParams.set(name, value);
  const client = createPrismaClient({ url: own.toString() });
  try {
    return await body(client);
  } finally {
    await client.$disconnect();
  }
}

afterAll(async () => {
  await removeCreatedUsers();
  await db.$disconnect();
});

describe('a server whose TimeZone is not UTC', () => {
  beforeAll(async () => {
    await db.$executeRawUnsafe(`ALTER DATABASE "${database}" SET timezone = 'America/Santiago'`);
  });
  afterAll(async () => {
    await db.$executeRawUnsafe(`ALTER DATABASE "${database}" RESET timezone`);
  });

  it('stores and reads the same instant as Postgres itself', async () => {
    const at = new Date('2027-06-01T10:20:30.456Z');
    await withClient({}, async (client) => {
      const user = await client.user.create({
        data: {
          email: `tz-${randomUUID()}@rag.test`,
          name: 'Zone',
          passwordHash: 'x',
          createdAt: at,
        },
      });
      try {
        expect(user.createdAt).toEqual(at);
        const [row] = await client.$queryRaw<{ epoch: number; created_at: Date; found: boolean }[]>`
          SELECT (extract(epoch FROM created_at) * 1000)::float8 AS epoch,
                 created_at, created_at = ${at} AS found
          FROM users WHERE id = ${user.id}`;
        expect(row).toEqual({ epoch: at.getTime(), created_at: at, found: true });
      } finally {
        await client.user.delete({ where: { id: user.id } });
      }
    });
  });

  it('agrees with now(), which decides when an abandoned answer is settled', async () => {
    await withClient({}, async (client) => {
      const [row] = await client.$queryRaw<{ apart: number }[]>`
        SELECT abs(extract(epoch FROM now() - ${new Date()}::timestamptz))::float8 AS apart`;
      expect(row!.apart).toBeLessThan(60);
    });
  });
});

describe('the parameters in DATABASE_URL that the driver ignores', () => {
  it('keeps to connection_limit', async () => {
    const pids = await withClient({ connection_limit: '1' }, (client) =>
      Promise.all(
        [1, 2, 3].map(
          () => client.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid FROM pg_sleep(0.05)`,
        ),
      ),
    );
    expect(new Set(pids.map(([row]) => row!.pid)).size).toBe(1);
  });

  it('reads the tables of the schema it names', async () => {
    const other = withClient({ schema: 'not_this_one' }, (client) => client.user.count());
    await expect(other).rejects.toMatchObject({ code: 'P2021' });
  });
});
