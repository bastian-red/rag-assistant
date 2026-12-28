/**
 * The API's entry point.
 *
 * `loadConfig()` and `assertBootable()` run **before** `NestFactory.create`, and
 * that order is the point. A Nest bootstrap failure is a stack trace with the one
 * useful line somewhere in the middle; a config failure here is a sentence naming
 * the variables to fix. The same values are parsed again inside the module graph,
 * which is free: `loadConfig` is pure.
 */
import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { JSON_BODY_LIMIT_BYTES, assertBootable } from './config/boot';
import { loadConfig } from './config/config';

async function main(): Promise<void> {
  const config = loadConfig();
  assertBootable(config);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Nest's own logger, minus `log` and `verbose`. The API is not the place for
    // a line per request; that is a reverse proxy's job, and in development it is
    // noise that hides the one warning that matters.
    logger: ['error', 'warn'],
    // The body parser is configured below with an explicit ceiling instead.
    bodyParser: false,
  });

  // An explicit ceiling, below Express's 100 KB default: the largest JSON body
  // is a question. `boot.ts` says why 64 KB.
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT_BYTES });

  // For a proxy in front of this API, which is the one hop trusted: trusting every hop
  // means trusting a header the browser can set. The web server does not use it, it signs
  // the visitor's address (common/throttle.ts).
  app.set('trust proxy', 1);

  // Nest's default is to keep the process alive on SIGTERM. Enabling this is what
  // makes `PrismaService.onModuleDestroy` and `RedisService.onApplicationShutdown` run,
  // so a restart returns its connections instead of leaving Postgres to time them
  // out.
  // It exits with 0. By default Nest sends itself the signal again, which reads as killed.
  app.enableShutdownHooks([], { useProcessExit: true });

  await app.listen(config.port);
  console.warn(`[api] listening on :${String(config.port)}`);
}

main().catch((error: unknown) => {
  // The message alone. `ConfigError` and `BootError` are written to be read by
  // whoever is starting the process, and a stack in front of "fix these in .env"
  // buries the one line that matters.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
