import { defineConfig, localDiskStorage, slugField } from 'gluon-cms';
import { __DB_ADAPTER__ } from '__DB_PACKAGE__';
import { defaultLocale, locales } from './src/lib/locales.js';

/** @param {{ user?: any }} args */
const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));
/** @param {{ user?: any }} args */
const isEditor = ({ user }) => Boolean(user?.roles?.some((/** @type {string} */ role) => role === 'admin' || role === 'editor'));
const anyone = () => true;

/** Content that visitors read and editors change. Only published entries reach visitors. */
const publicContent = { read: anyone, create: isEditor, update: isEditor, delete: isAdmin };

/** Deleted entries can be restored for 30 days. */
const trash = { retentionDays: 30 };

/** Media also holds PDF files; picture fields offer only what they can show. */
const pictures = { mimeType: { like: 'image/' } };

/** Collections with their own pages: what links can point to. Keep in step with `addresses` in src/lib/site.js. */
const linkable = ['pages'];

const prose = { headings: [2, 3], internalLinks: linkable, uploads: ['media'] };

/** Where an entry's page is, for the live preview. @param {(slug: string) => string} path */
const preview = (path) => ({
  url: (/** @type {any} */ { data, locale }) => `${locale === defaultLocale ? '' : `/${locale}`}${path(data.slug ?? '')}` || '/',
  breakpoints: [
    { label: 'Mobile', width: 375, height: 667 },
    { label: 'Tablet', width: 768, height: 1024 }
  ]
});

/** A path on this site or a web, email or phone address: keeps `javascript:` out of links. @param {unknown} value */
const isLink = (value) =>
  !value ||
  (typeof value === 'string' && /^(\/(?!\/)|https?:\/\/\S+$|mailto:\S+$|tel:\S+$)/.test(value.trim())) ||
  'Use a path such as /about, or an address that starts with https://.';

/** A link: to an entry, which keeps working when its slug changes, or to any address. */
const linkFields = [
  { name: 'label', type: 'text', maxLength: 40 },
  { name: 'entry', type: 'relationship', relationTo: linkable, label: 'Links to' },
  {
    name: 'href',
    type: 'text',
    label: 'Or an address',
    validate: isLink,
    admin: { placeholder: '/about', description: 'Used when no entry is chosen. Paths on this site have no language prefix.' }
  }
];

/** The links of a menu. Each language has its own. */
const menu = {
  name: 'items',
  type: 'array',
  localized: true,
  maxRows: 8,
  labels: { singular: 'Link', plural: 'Links' },
  fields: [...linkFields, { name: 'newTab', type: 'checkbox', label: 'Open in a new tab' }]
};

export default defineConfig(({ env }) => {
  const production = env.NODE_ENV === 'production';
  return {
    secret: env.GLUON_SECRET,
    // Development follows this file by itself; production applies the reviewed files in migrations/.
    db: __DB_ADAPTER__({
      url: __DB_URL__,
      push: !production,
      ...(production ? { migrate: 'onStartup' } : {})
    }),
    localization: { locales, defaultLocale },
    upload: { storage: localDiskStorage({ dir: env.UPLOADS_DIR ?? '.data/uploads' }) },
    admin: { user: 'users' },

    collections: [
      {
        slug: 'pages',
        labels: { singular: 'Page', plural: 'Pages' },
        admin: {
          useAsTitle: 'title',
          defaultColumns: ['title', 'slug', 'updatedAt'],
          group: 'Website',
          description: 'Pages built from sections. The page with the slug “home” is the front page.',
          livePreview: preview((slug) => (slug === 'home' ? '' : `/${slug}`))
        },
        versions: { drafts: true, maxPerDoc: 50 },
        trash,
        access: publicContent,
        fields: [
          { name: 'title', type: 'text', required: true, localized: true, maxLength: 120 },
          slugField({ from: 'title' }),
          {
            type: 'tabs',
            tabs: [
              {
                label: 'Content',
                fields: [
                  {
                    // Each block needs a component in src/lib/blocks/Blocks.svelte.
                    name: 'layout',
                    type: 'blocks',
                    localized: true, // each language builds its own page
                    label: 'Sections',
                    labels: { singular: 'Section', plural: 'Sections' },
                    blocks: [
                      {
                        slug: 'hero',
                        labels: { singular: 'Hero', plural: 'Heroes' },
                        fields: [
                          { name: 'heading', type: 'text', required: true, maxLength: 120 },
                          { name: 'text', type: 'textarea', maxLength: 300 },
                          { name: 'image', type: 'upload', relationTo: 'media', filterOptions: pictures },
                          { name: 'link', type: 'group', label: 'Button', fields: linkFields }
                        ]
                      },
                      {
                        slug: 'text',
                        labels: { singular: 'Text', plural: 'Texts' },
                        fields: [{ name: 'content', type: 'richText', required: true, features: prose }]
                      },
                      {
                        slug: 'features',
                        labels: { singular: 'Feature list', plural: 'Feature lists' },
                        fields: [
                          { name: 'heading', type: 'text', required: true, maxLength: 120 },
                          {
                            name: 'items',
                            type: 'array',
                            minRows: 1,
                            maxRows: 8,
                            labels: { singular: 'Feature', plural: 'Features' },
                            fields: [
                              { name: 'title', type: 'text', required: true, maxLength: 80 },
                              { name: 'text', type: 'textarea', required: true, maxLength: 300 }
                            ]
                          }
                        ]
                      },
                      {
                        slug: 'imageText',
                        labels: { singular: 'Picture with text', plural: 'Pictures with text' },
                        fields: [
                          { name: 'heading', type: 'text', required: true, maxLength: 120 },
                          { name: 'text', type: 'richText', required: true, features: { ...prose, headings: false, uploads: [] } },
                          { name: 'image', type: 'upload', relationTo: 'media', required: true, filterOptions: pictures },
                          { name: 'side', type: 'select', label: 'Picture position', options: ['start', 'end'], defaultValue: 'end' },
                          { name: 'link', type: 'group', label: 'Button', fields: linkFields }
                        ]
                      },
                      {
                        slug: 'cta',
                        labels: { singular: 'Call to action', plural: 'Calls to action' },
                        fields: [
                          { name: 'heading', type: 'text', required: true, maxLength: 120 },
                          { name: 'text', type: 'textarea', maxLength: 300 },
                          { name: 'link', type: 'group', label: 'Button', fields: linkFields }
                        ]
                      }
                    ]
                  }
                ]
              },
              {
                label: 'Search engines',
                fields: [
                  {
                    name: 'seo',
                    type: 'group',
                    label: 'Search engines',
                    fields: [
                      { name: 'title', type: 'text', localized: true, maxLength: 70, admin: { description: 'Defaults to the page title.' } },
                      { name: 'description', type: 'textarea', localized: true, maxLength: 160 }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        slug: 'media',
        labels: { singular: 'Media', plural: 'Media' },
        admin: { useAsTitle: 'alt', listSearchableFields: ['alt', 'filename'], group: 'Website' },
        trash,
        access: publicContent,
        upload: {
          mimeTypes: ['image/*', 'application/pdf'],
          imageSizes: [
            { name: 'thumbnail', width: 400, height: 300 }, // cropped around the focal point
            { name: 'medium', width: 960 },
            { name: 'large', width: 1920 }
          ]
        },
        fields: [
          { name: 'alt', type: 'text', required: true, localized: true, label: 'Alternative text', admin: { description: 'Describe the image for people who cannot see it.' } }
        ]
      },
      {
        slug: 'users',
        labels: { singular: 'User', plural: 'Users' },
        auth: true,
        admin: { useAsTitle: 'name', defaultColumns: ['name', 'email', 'roles'], group: 'People' },
        access: {
          read: isEditor,
          create: isAdmin,
          update: (/** @type {any} */ { user }) => isAdmin({ user }) || (user ? { id: { equals: user.id } } : false),
          delete: isAdmin
        },
        fields: [
          { name: 'name', type: 'text', required: true },
          {
            name: 'roles',
            type: 'select',
            hasMany: true,
            options: ['admin', 'editor'],
            access: { create: isAdmin, update: isAdmin } // nobody can make themselves an administrator
          }
        ]
      }
    ],

    globals: [
      { slug: 'navigation', label: 'Navigation', access: { read: anyone, update: isEditor }, fields: [menu] },
      {
        slug: 'footer',
        label: 'Footer',
        access: { read: anyone, update: isEditor },
        fields: [{ name: 'text', type: 'textarea', localized: true, maxLength: 300 }, menu]
      },
      {
        slug: 'site-settings',
        label: 'Site settings',
        access: { read: anyone, update: isAdmin },
        fields: [
          { name: 'siteName', type: 'text', required: true, localized: true },
          { name: 'description', type: 'textarea', localized: true, maxLength: 160, label: 'Default description for search engines' }
        ]
      }
    ]
  };
});
