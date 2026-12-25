import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createCMS } from '../../gluon-cms/src/index.js';
import { databaseFile, sqliteAdapter } from '../src/index.js';

/** @type {string} */
let dir;
beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'gluon sqlite '))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('makes the folder the database file goes in', async () => {
  const file = path.join(dir, 'new', 'folder', 'cms.db');
  const cms = await createCMS(
    { secret: 'x'.repeat(40), db: sqliteAdapter({ url: `file:${file}`, push: true }), collections: [{ slug: 'notes', fields: [{ name: 'title', type: 'text' }] }] },
    { env: {} }
  );
  await cms.create({ collection: 'notes', data: { title: 'a' }, overrideAccess: true });
  await cms.close();
  expect(existsSync(file)).toBe(true);
});

test('finds the file in each form of url', () => {
  expect(databaseFile('file:./data/cms.db')).toBe('./data/cms.db');
  expect(databaseFile('file:data/cms.db?mode=rwc')).toBe('data/cms.db');
  expect(databaseFile('file:///srv/my%20site/cms.db')).toBe('/srv/my site/cms.db');
  for (const url of [':memory:', 'file::memory:', 'libsql://db.example.com', 'https://db.example.com']) expect(databaseFile(url)).toBe(null);
});
