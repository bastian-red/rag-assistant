/**
 * The built worker with no database. It must stop before it opens the queue: a
 * worker that starts anyway takes jobs and marks their documents failed.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { expect, it } from 'vitest';

it('exits and says why when Postgres is not there', () => {
  const result = spawnSync(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
    env: {
      ...process.env,
      INGEST_PORT: '4998',
      DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none',
    },
    encoding: 'utf8',
    timeout: 25_000,
  });

  expect(result.stderr).toContain('Cannot reach Postgres: DatabaseNotReachable');
  expect(result.status).toBe(1);
});
