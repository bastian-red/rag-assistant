/**
 * The built API, started the way the image starts it, with no database to talk to.
 * The `pg` driver connects on the first query, so without the query at boot this
 * process would listen and look healthy to whatever started it.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { expect, it } from 'vitest';

it('exits and says why when Postgres is not there', () => {
  const result = spawnSync(process.execPath, [join(__dirname, '../dist/main.js')], {
    env: {
      ...process.env,
      PORT: '4999',
      DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none',
    },
    encoding: 'utf8',
    timeout: 25_000,
  });

  expect(result.stderr).toContain('Cannot reach Postgres: DatabaseNotReachable');
  expect(result.status).toBe(1);
});
