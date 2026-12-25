/**
 * The worker assembled: Postgres, Redis, the model client, the queue
 * consumer, the start-up reconcile and the health server. `main.ts` runs it;
 * the crash test runs it in a child it can kill.
 */
import { createPrismaClient, databaseErrorSummary, pingDatabase } from '@rag/db';
import { createOllama } from '@rag/llm';
import { INGEST_QUEUE } from '@rag/shared';
import { sweepUploads } from '@rag/shared/server';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import type { IngestConfig } from './config';
import { redisPublisher } from './events';
import { healthReporter, startHealthServer } from './health';
import { reconcile } from './reconcile';
import { knownUploads } from './store';
import { startWorker } from './worker';

export interface RunningIngest {
  readonly port: number;
  close(): Promise<void>;
}

export async function startIngest(
  config: IngestConfig,
  log: (line: string) => void = (line) => console.warn(line),
): Promise<RunningIngest> {
  const prisma = createPrismaClient({ url: config.databaseUrl });
  // Before the queue opens: a worker with no database would take jobs and fail them.
  await pingDatabase(prisma);
  // Two connections: BullMQ's consumer blocks on its own (and requires
  // `maxRetriesPerRequest: null`), and a publish must never queue behind it.
  const queueConnection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
  const ollama = createOllama({ baseUrl: config.ollamaUrl });
  const publish = redisPublisher(redis);

  const deps = {
    prisma,
    embed: (texts: readonly string[]) => ollama.embed(config.embedModel, texts),
    embeddingSpace: () => ollama.embeddingSpace(config.embedModel),
    uploadDir: config.uploadDir,
    publish,
  };
  const worker = startWorker(deps, {
    connection: queueConnection,
    concurrency: config.concurrency,
    lockMs: config.lockMs,
    log,
  });
  const queue = new Queue(INGEST_QUEUE, { connection: queueConnection });
  const sweep = async (when: string) => {
    // Files no row names: a crash or a failed insert between the API's rename
    // and its insert, or a staged upload whose connection died. Before the documents
    // are queued, so a file that is put back is there when its document is read.
    const files = await sweepUploads(config.uploadDir, (owner, shas) =>
      knownUploads(prisma, owner, shas),
    );
    const done = [
      [files.orphans, 'stored file(s) with no document set aside in .orphans/'],
      [files.restored, 'set-aside file(s) put back, their documents are here again'],
      [files.deleted, 'set-aside file(s) deleted after 30 days'],
      [files.partials, 'partial upload(s) removed'],
    ] as const;
    for (const [count, what] of done) {
      if (count > 0) log(`[ingest] ${String(count)} ${what}, ${when}`);
    }
    // The space is read from the model server; when it is down, the stale
    // pass waits for the next sweep rather than guessing.
    const space = await ollama.embeddingSpace(config.embedModel).catch(() => null);
    const found = await reconcile(prisma, queue, space);
    if (found.unfinished > 0) {
      log(`[ingest] queued ${String(found.unfinished)} unfinished document(s) found ${when}`);
    }
    if (found.stale === null) {
      log(`[ingest] could not read the embedding space ${when}; stale chunks not checked`);
    } else if (found.stale > 0) {
      log(
        `[ingest] queued ${String(found.stale)} document(s) embedded in another space than ${space ?? ''}, found ${when}`,
      );
    }
    return files;
  };
  const { foreign } = await sweep('at start');
  // Once, not every minute: nothing changes until somebody acts on it.
  if (foreign > 0) {
    log(
      `[ingest] ${String(foreign)} stored file(s) belong to accounts this database does not have; left alone. Is DATABASE_URL the right one for ${config.uploadDir}?`,
    );
  }
  let sweeping: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    sweeping = sweep('on the periodic sweep').catch((error: unknown) => {
      const name = error instanceof Error ? error.name : 'error';
      log(`[ingest] periodic sweep failed: ${databaseErrorSummary(error) ?? name}`);
    });
  }, config.sweepMs);
  timer.unref();

  const server = await startHealthServer(
    healthReporter({
      prisma,
      redis,
      ollama,
      embedModel: config.embedModel,
      uploadDir: config.uploadDir,
      version: config.appVersion,
      workerRunning: () => worker.isRunning(),
    }),
    config.port,
  );
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : config.port;
  log(
    `[ingest] health on :${String(port)}, consuming '${INGEST_QUEUE}' x${String(config.concurrency)}`,
  );

  return {
    port,
    close: async () => {
      clearInterval(timer);
      await sweeping;
      // The consumer first, so no job starts on connections about to close.
      await worker.close();
      await queue.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      queueConnection.disconnect();
      redis.disconnect();
      await prisma.$disconnect();
    },
  };
}
