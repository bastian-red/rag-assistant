/**
 * Text Postgres cannot store. A NUL is valid JSON and valid UTF-8, so only a check
 * of our own can answer 400 before the database refuses it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { boot, call, newUser, upload, type Harness } from './support';

let h: Harness;
let user: Awaited<ReturnType<typeof newUser>>;
let collectionId: string;
let conversationId: string;

beforeAll(async () => {
  h = await boot();
  user = await newUser(h.db, 'nul');
  collectionId = (await h.db.collection.create({ data: { ownerId: user.id, name: 'Shelf' } })).id;
  conversationId = (await h.db.conversation.create({ data: { ownerId: user.id, title: 'Q' } })).id;
});
afterAll(() => h.close());

describe('a NUL character', () => {
  it('answers 400 and names the field, in every free text', async () => {
    const cases: [string, object, string][] = [
      ['/collections', { name: 'a\0b' }, 'name'],
      [`/chat/${conversationId}/messages`, { content: 'a\0b' }, 'content'],
      [
        '/auth/sign-up',
        { email: 'nul@rag.test', name: 'a\0b', password: 'long-enough-password' },
        'name',
      ],
    ];
    for (const [path, body, field] of cases) {
      const reply = await call(h, 'POST', path, { user, body });
      expect([path, reply.status, reply.body]).toEqual([
        path,
        400,
        expect.objectContaining({ code: 'INVALID', fields: [field] }),
      ]);
    }
  });

  it('answers 400 in an id: a path, a query, a form field', async () => {
    const paths: [string, string][] = [
      ['DELETE', '/collections/a%00b'],
      ['GET', '/documents/a%00b'],
      ['GET', '/documents/a%00b/file'],
      ['GET', '/documents?collectionId=a%00b'],
      ['GET', '/conversations/a%00b'],
    ];
    for (const [method, path] of paths) {
      expect([path, (await call(h, method, path, { user })).status]).toEqual([path, 400]);
    }
    const bytes = new TextEncoder().encode('# Notes\n');
    const reply = await upload(h, user, { collectionId: 'a\0b', filename: 'n.md', bytes });
    expect(reply.status).toBe(400);
  });

  it('is refused in an uploaded text and in a file name', async () => {
    for (const [filename, text, status] of [
      ['n.md', 'a\0b', 415],
      ['a\0b.md', '# N', 400],
    ] as const) {
      const bytes = new TextEncoder().encode(text);
      expect((await upload(h, user, { collectionId, filename, bytes })).status).toBe(status);
    }
  });
});
