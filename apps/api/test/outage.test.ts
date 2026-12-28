/**
 * The API when Redis goes away while it runs, and when it is stopped.
 *
 * This starts the built program, because the question is what the process does and which code
 * it exits with.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { proxyTo } from './proxy';
import { boot, call, newUser, randomAddress, upload, type Harness } from './support';

const PORT = 14_212;

let harness: Harness;
/** The program under test, in the shape `call` takes. */
let api: Harness;
let child: ChildProcess;
let redis: Awaited<ReturnType<typeof proxyTo>>;
let user: Awaited<ReturnType<typeof newUser>>;

/** `/health` also reports the model server, so this reads what it says about Redis. */
const redisIs = async () => {
  const reply = await call<{ checks: { name: string; status: string }[] }>(
    api,
    'GET',
    '/health',
  ).catch(() => null);
  return reply?.body.checks.find(({ name }) => name === 'redis')?.status;
};

beforeAll(async () => {
  harness = await boot();
  api = { ...harness, base: `http://127.0.0.1:${String(PORT)}` };
  user = await newUser(harness.db, 'outage');
  redis = await proxyTo(process.env.REDIS_URL!);
});

afterAll(async () => {
  redis.cut();
  await harness.db.user.delete({ where: { id: user.id } });
  await harness.close();
});

beforeEach(async () => {
  child = spawn(process.execPath, [join(__dirname, '../dist/main.js')], {
    stdio: 'ignore',
    env: { ...process.env, REDIS_URL: redis.url, PORT: String(PORT), API_PORT: String(PORT) },
  });
  await expect.poll(redisIs, { timeout: 20_000 }).toBe('ok');
});

afterEach(() => {
  child.kill('SIGKILL');
});

describe.each([
  ['refuses connections', () => redis.cut(), () => redis.restore()],
  ['holds them and says nothing', () => redis.freeze(), () => redis.thaw()],
])('while Redis %s', (_how, lose, recover) => {
  it('people can work, guessing still ends, and it recovers and stops cleanly', async () => {
    lose();
    try {
      const started = Date.now();
      expect((await call(api, 'GET', '/collections', { user })).status).toBe(200);
      expect(Date.now() - started).toBeLessThan(5_000);

      const address = randomAddress();
      const attempts: number[] = [];
      for (let n = 0; n < 11; n += 1) {
        const body = { email: `${String(n)}-${address}@rag.test`, password: 'wrong-password' };
        attempts.push((await call(api, 'POST', '/auth/sign-in', { address, body })).status);
      }
      expect(attempts).toEqual([...Array<number>(10).fill(400), 429]);
      expect(await redisIs()).toBe('fail');
    } finally {
      await recover();
    }
    await expect.poll(redisIs, { timeout: 10_000 }).toBe('ok');

    child.kill('SIGTERM');
    await once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
    expect(child.exitCode).toBe(0);
  });

  it('an upload is kept in the queue, a delete goes through, and neither waits for Redis', async () => {
    const { id: collectionId } = await harness.db.collection.create({
      data: { ownerId: user.id, name: `Outage ${randomAddress()}` },
    });
    const file = {
      collectionId,
      filename: 'notes.md',
      bytes: Buffer.from(`# Notes ${randomAddress()}`),
    };
    const kept = await upload(api, user, { ...file, bytes: Buffer.from(randomAddress()) });
    expect(kept.body).toMatchObject({ document: { status: 'QUEUED' } });
    const { document } = kept.body as { document: { id: string } };

    lose();
    try {
      const started = Date.now();
      expect((await upload(api, user, file)).body).toMatchObject({
        document: { status: 'QUEUED', error: null },
      });
      expect((await call(api, 'DELETE', `/documents/${document.id}`, { user })).status).toBe(204);
      expect(Date.now() - started).toBeLessThan(8_000);
    } finally {
      await recover();
    }
    await expect.poll(redisIs, { timeout: 10_000 }).toBe('ok');
  });

  it('stops cleanly without it', async () => {
    lose();
    try {
      child.kill('SIGTERM');
      await once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
      expect(child.exitCode).toBe(0);
    } finally {
      await recover();
    }
  });
});
