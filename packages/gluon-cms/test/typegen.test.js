import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { generateTypes } from '../src/typegen/generate.js';
import { run } from '../src/cli/index.js';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, '..');

/** A config with every kind of field. */
function siteConfig() {
  return {
    db: sqliteAdapter({ url: ':memory:' }),
    localization: { locales: ['en', 'ar'] },
    collections: [
      {
        slug: 'users',
        auth: true,
        fields: [{ name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'] }]
      },
      {
        slug: 'media',
        labels: { singular: 'Media', plural: 'Media' },
        upload: { focalPoint: true },
        fields: [{ name: 'alt', type: 'text', required: true }]
      },
      {
        slug: 'insights',
        versions: { drafts: true },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'views', type: 'number' },
          { name: 'featured', type: 'checkbox' },
          { name: 'publishedAt', type: 'date' },
          { name: 'kind', type: 'select', options: [{ value: 'news', label: 'News' }, { value: "it's", label: 'Quote' }] },
          { name: 'body', type: 'richText' },
          { name: 'secretNote', type: 'text', hidden: true },
          { name: 'internal', type: 'text', access: { read: () => false } },
          { name: 'author', type: 'relationship', relationTo: 'users' },
          { name: 'image', type: 'upload', relationTo: 'media', required: true },
          { name: 'related', type: 'relationship', relationTo: ['insights', 'users'], hasMany: true },
          {
            type: 'tabs',
            tabs: [{ label: 'SEO', fields: [{ name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text', admin: { description: 'For search engines.' } }] }] }]
          },
          { type: 'row', fields: [{ name: 'links', type: 'array', fields: [{ name: 'url', type: 'text', required: true }] }] },
          {
            name: 'layout',
            type: 'blocks',
            blocks: [
              { slug: 'hero', fields: [{ name: 'heading', type: 'text', required: true }] },
              { slug: 'divider', fields: [{ name: 'style', type: 'select', options: ['line', 'space'] }] }
            ]
          }
        ]
      }
    ],
    globals: [{ slug: 'navigation', fields: [{ name: 'items', type: 'array', fields: [{ name: 'label', type: 'text' }] }] }]
  };
}
const config = () => sanitizeConfig(siteConfig(), { env: {}, building: true });

describe('generated types', () => {
  test('one interface per collection, global and block, read in one language', () => {
    const out = generateTypes(config());
    expect(out).toContain("import type { RichTextDocument, UploadSize } from 'gluon-cms/types';");
    expect(out).toMatch(/export interface User \{[^}]*email: string;[^}]*roles: \('admin' \| 'editor'\)\[\] \| null;/);
    expect(out).not.toMatch(/password/);
    // Upload collections: file fields, image-only fields nullable, url added on read.
    expect(out).toMatch(/export interface Media \{[^}]*filename: string;[^}]*width: number \| null;[^}]*sizes: Record<string, UploadSize>;[^}]*focalX: number \| null;[^}]*alt: string;[^}]*url\?: string;/);
    const insight = out.slice(out.indexOf('export interface Insight {'), out.indexOf('\n}', out.indexOf('export interface Insight {')));
    expect(insight).toContain('  title: string;');
    expect(insight).toContain('  views: number | null;');
    expect(insight).toContain('  featured: boolean | null;');
    expect(insight).toContain("  kind: 'news' | 'it\\'s' | null;");
    expect(insight).toContain('  body: RichTextDocument | null;');
    expect(insight).not.toContain('secretNote');
    expect(insight).toContain('  internal?: string | null;');
    expect(insight).toContain('  author: string | User | null;');
    expect(insight).toContain('  image: string | Media;');
    expect(insight).toContain("  related: ({ relationTo: 'insights'; value: string | Insight } | { relationTo: 'users'; value: string | User })[] | null;");
    expect(insight).toContain('    /** For search engines. */\n    title: string | null;');
    expect(insight).toContain('  links: {\n    id: string;\n    url: string;\n  }[];');
    expect(insight).toContain('  layout: (HeroBlock | DividerBlock)[];');
    expect(insight).toContain("  _status?: 'draft' | 'published';");
    expect(out).toMatch(/export interface HeroBlock \{\n  id: string;\n  blockType: 'hero';\n  blockName\?: string \| null;\n  heading: string;\n\}/);
    expect(out).toMatch(/export interface DividerBlock \{\n  id: string;\n  blockType: 'divider';\n  blockName\?: string \| null;\n  style: 'line' \| 'space' \| null;\n\}/);
    expect(out).toMatch(/export interface Navigation \{[^}]*items: \{\n    id: string;\n    label: string \| null;\n  \}\[\];/);
    expect(out).toMatch(/collections: \{\n    users: User;\n    media: Media;\n    insights: Insight;\n  \};/);
    expect(out).toContain("  locale: 'en' | 'ar';");
    expect(out).toContain("declare module 'gluon-cms/types' {\n  interface GeneratedTypes extends Config {}\n}");
  });

  test('the JSDoc format has the same types as @typedefs', () => {
    const out = generateTypes(config(), { format: 'jsdoc' });
    expect(out).toContain("/** @typedef {import('gluon-cms/types').RichTextDocument} RichTextDocument */");
    expect(out).toMatch(/ \* @typedef \{\{\n \*   id: string;[\s\S]*?\}\} Insight\n/);
    expect(out).not.toContain('declare module');
  });

  test('the Local API is typed by them (checked with the TypeScript compiler)', () => {
    const dir = path.join(here, '.tmp', `types-${process.pid}-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(path.join(dir, 'cms-types.d.ts'), generateTypes(config()));
      writeFileSync(
        path.join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2023',
            module: 'nodenext',
            moduleResolution: 'nodenext',
            strict: true,
            noEmit: true,
            allowJs: true,
            checkJs: false,
            skipLibCheck: true,
            types: ['node'],
            typeRoots: [path.join(pkg, '../../node_modules/@types')],
            paths: {
              'gluon-cms': [path.join(pkg, 'src/index.js')],
              'gluon-cms/types': [path.join(pkg, 'src/types.d.ts')]
            }
          },
          files: ['app.ts', 'cms-types.d.ts']
        })
      );
      writeFileSync(
        path.join(dir, 'app.ts'),
        `import { createCMS } from 'gluon-cms';
import type { Insight, Media } from './cms-types.js';

export async function check() {
  const cms = await createCMS({} as any);
  const { docs, totalPages } = await cms.find({ collection: 'insights', where: { title: { like: 'water' } } });
  const first: Insight | undefined = docs[0];
  const title: string = docs[0].title;
  const pages: number = totalPages;
  const image = docs[0].image;
  const alt: string | undefined = typeof image === 'object' ? image.alt : undefined;
  const media: Media = await cms.findByID({ collection: 'media', id: 'x' });
  await cms.create({ collection: 'insights', data: { title: 'New', kind: 'news', image: 'm1' } });
  const nav = await cms.findGlobal({ slug: 'navigation' });
  const label: string | null | undefined = nav.items[0]?.label;
  const block = docs[0].layout[0];
  if (block?.blockType === 'hero') { const heading: string = block.heading; void heading; }

  // @ts-expect-error: no such collection
  await cms.find({ collection: 'insight' });
  // @ts-expect-error: no such field
  docs[0].titel;
  // @ts-expect-error: not one of the options
  await cms.create({ collection: 'insights', data: { kind: 'opinion' } });
  // @ts-expect-error: no such global
  await cms.findGlobal({ slug: 'footer' });
  void first; void title; void pages; void alt; void media; void label;
}
`
      );
      const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
      let output = '';
      try {
        execFileSync(process.execPath, [tsc, '-p', dir], { encoding: 'utf8' });
      } catch (err) {
        output = String(/** @type {any} */ (err).stdout ?? err);
      }
      // Errors in the package's own JS are not checked here (checkJs is off); only app.ts.
      expect(output).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test('gluon generate:types writes the file, and leaves it alone when nothing changed', async () => {
    const dir = path.join(here, '.tmp', `cli-types-${process.pid}-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(
        path.join(dir, 'cms.config.js'),
        `export default { db: { name: 'none', init() { throw new Error('the database is not needed'); } },
  collections: [{ slug: 'notes', fields: [{ name: 'text', type: 'text' }] }] };
`
      );
      const out = [];
      const cli = (...args) => run(args, { cwd: dir, log: (m) => out.push(m), env: {} });
      expect(await cli('generate:types')).toBe(0);
      expect(out.pop()).toMatch(/Wrote src[\\/]lib[\\/]cms-types\.d\.ts \(1 collection\(s\), 0 global\(s\)\)/);
      expect(readFileSync(path.join(dir, 'src/lib/cms-types.d.ts'), 'utf8')).toContain('export interface Note {');
      expect(await cli('generate:types')).toBe(0);
      expect(out.pop()).toMatch(/up to date/);
      expect(await cli('generate:types', '--format', 'jsdoc')).toBe(0);
      expect(readFileSync(path.join(dir, 'src/lib/cms-types.js'), 'utf8')).toContain('@typedef');
      expect(await cli('generate:types', '--format', 'yaml')).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
