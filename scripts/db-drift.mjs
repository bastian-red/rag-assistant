#!/usr/bin/env node
/**
 * Prove the live database matches the Prisma schema.
 *
 * `prisma migrate status` reads the migration LEDGER and never compares a
 * column, so an applied migration edited afterwards is invisible to it. This
 * runs `prisma migrate diff` from the live database to the datamodel instead.
 *
 * What the diff cannot see is the hand-written half, which Prisma proposes to
 * drop (composite foreign keys, and from step 3 the HNSW and full-text indexes
 * Prisma cannot describe). Those statements are expected and filtered; every other difference is real drift. The list is
 * HAND_WRITTEN_DIFF_OBJECTS in packages/db/src/constraints.ts, read from the
 * built package (db-drift.sh and integration.sh build it first), so the names
 * live in one place and constraints.test.ts proves each is in a migration.
 * Prisma can only propose to drop what is there, so a name on the list that the
 * diff does NOT mention is an object this database has lost: that is drift too.
 * Without the HNSW index every question still answers, only slower.
 *
 *   node scripts/db-drift.mjs     (DATABASE_URL)
 *   node scripts/db-drift.mjs --self-test     (no database)
 *
 * It first checks the ledger the other way round: every applied migration's
 * checksum against its file. `prisma migrate deploy` skips an applied
 * migration even when its file was edited afterwards, so a database migrated
 * before an edit keeps the old SQL, and every lane run against it tests the
 * old SQL (two fixed CHECKs "failed" in rag_it this way, 2026-11-01).
 *
 * 0 = matches. 1 = drift or an edited migration, with what to do. 2 = could not run.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What the diff says that is not expected: other blocks, and hand-written objects it never names. */
function judge(diff, handWritten) {
  // Quoted exactly as Prisma prints it.
  const names = (block, name) => block.includes(`"${name}"`);
  const real = diff
    .split(/\n(?=-- )/u)
    .filter((block) => !handWritten.some((name) => names(block, name)))
    .join('\n')
    .trim();
  return {
    drift: /this is an empty migration/iu.test(real) ? '' : real,
    missing: handWritten.filter((name) => !names(diff, name)),
  };
}

if (process.argv.includes('--self-test')) {
  const fk = '-- DropForeignKey\nALTER TABLE "a" DROP CONSTRAINT "a_fkey";\n';
  const index = '-- DropIndex\nDROP INDEX "a_hnsw_idx";\n';
  const column = '-- AlterTable\nALTER TABLE "a" DROP COLUMN "b";';
  const empty = '-- This is an empty migration.';
  const handWritten = ['a_fkey', 'a_hnsw_idx'];
  const cases = [
    ['all there', `${fk}\n${index}`, handWritten, '', []],
    ['the index is gone', fk, handWritten, '', ['a_hnsw_idx']],
    ['everything is gone', empty, handWritten, '', handWritten],
    ['a longer name is not it', index.replace('idx', 'idx2'), ['a_hnsw_idx'], null, ['a_hnsw_idx']],
    ['another difference', `${fk}\n${index}\n${column}`, handWritten, column, []],
    ['nothing hand-written', empty, [], '', []],
  ];
  const wrong = cases.filter(([, diff, list, drift, missing]) => {
    const got = judge(diff, list);
    return (
      (drift === null ? got.drift === '' : got.drift !== drift) ||
      got.missing.join() !== missing.join()
    );
  });
  for (const [name] of wrong) console.error(`db-drift --self-test: wrong verdict for "${name}"`);
  if (wrong.length === 0) console.log(`db-drift --self-test: ${cases.length} cases pass.`);
  process.exit(wrong.length === 0 ? 0 : 1);
}

const dbPackage = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'db');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('db-drift: DATABASE_URL is not set.');
  process.exit(2);
}

const migrations = join(dbPackage, 'prisma', 'migrations');
const { createPrismaClient, HAND_WRITTEN_DIFF_OBJECTS } = createRequire(import.meta.url)(
  join(dbPackage, 'dist', 'index.js'),
);
const ledger = createPrismaClient({ url });
let applied;
try {
  applied = await ledger.$queryRawUnsafe(
    'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL',
  );
} catch (error) {
  console.error(`db-drift: could not read the migration ledger: ${error.message}`);
  process.exit(2);
} finally {
  await ledger.$disconnect();
}
const edited = applied.filter(({ migration_name: name, checksum }) => {
  const file = join(migrations, name, 'migration.sql');
  const exists = readdirSync(migrations).includes(name);
  return !exists || createHash('sha256').update(readFileSync(file)).digest('hex') !== checksum;
});
if (edited.length > 0) {
  const database = new URL(url).pathname.slice(1);
  console.error(
    `db-drift: ${database} applied ${edited.map((m) => m.migration_name).join(', ')} from a file that has since changed or gone.\n` +
      'migrate deploy will never re-apply it, so this database holds SQL the repo no longer has.\n' +
      `Recreate the database (for rag_it: drop it; ./scripts/integration.sh creates and migrates it again).`,
  );
  process.exit(1);
}

let diff;
try {
  diff = execFileSync(
    'pnpm',
    [
      'exec',
      'prisma',
      'migrate',
      'diff',
      // DATABASE_URL, through packages/db/prisma.config.ts.
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--script',
    ],
    {
      cwd: dbPackage,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
} catch (error) {
  console.error('db-drift: prisma migrate diff failed to run.');
  console.error(`${error.stdout ?? ''}${error.stderr ?? ''}`);
  process.exit(2);
}

// Empty is legitimate (step 1 has no hand-written objects yet); missing is not:
// a renamed export would otherwise filter nothing and pass silently.
if (!Array.isArray(HAND_WRITTEN_DIFF_OBJECTS)) {
  console.error('db-drift: could not read HAND_WRITTEN_DIFF_OBJECTS from packages/db/dist.');
  process.exit(2);
}
const { drift, missing } = judge(diff, HAND_WRITTEN_DIFF_OBJECTS);
if (missing.length > 0) {
  console.error(
    `db-drift: the database has lost ${missing.join(', ')}.\n` +
      'A migration creates each one by hand; run its statement again.',
  );
}
if (drift !== '') {
  console.error(
    'db-drift: the database does NOT match packages/db/prisma/schema.prisma. Prisma would need:\n',
  );
  console.error(drift);
}
if (missing.length > 0 || drift !== '') process.exit(1);
console.log('db-drift: the database matches packages/db/prisma/schema.prisma.');
