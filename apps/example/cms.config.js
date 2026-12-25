import { defineConfig, localDiskStorage, slugField } from 'gluon-cms';
import { richTextToPlainText } from 'gluon-cms/client';
import { postgresAdapter } from '@gluon-cms/db-postgres';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { definePayments, testGateway } from '@gluon-cms/payments';
import { stripe } from '@gluon-cms/payments/stripe';
import { s3Storage } from '@gluon-cms/storage-s3';

/** @param {{ user?: any }} args */
const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));
/** @param {{ user?: any }} args */
const isEditor = ({ user }) => Boolean(user?.roles?.some((/** @type {string} */ r) => r === 'admin' || r === 'editor'));
const anyone = () => true;

/** Content the public may read and editors may change. */
const publicContent = { read: anyone, create: isEditor, update: isEditor, delete: isAdmin };

/** SQLite by default; Postgres when DATABASE_URL is a postgres:// address. */
function database(/** @type {Record<string, string | undefined>} */ env) {
  const url = env.DATABASE_URL ?? 'file:.data/site.db';
  const production = env.NODE_ENV === 'production';
  /** @type {{ push: boolean, migrate?: 'onStartup' }} */
  const sync = { push: !production, ...(production ? { migrate: 'onStartup' } : {}) };
  // Migrations are written in each database's own SQL, so each has its own folder.
  return /^postgres(ql)?:/.test(url)
    ? postgresAdapter({ url, migrationDir: './migrations/postgres', ...sync })
    : sqliteAdapter({ url, migrationDir: './migrations/sqlite', ...sync });
}

/**
 * Uploads on this server's disk, or in a bucket (Amazon S3, Cloudflare R2, MinIO…) when S3_BUCKET
 * is set. The bucket can stay private: Gluon serves the files, with the same access rules.
 */
function storage(/** @type {Record<string, string | undefined>} */ env) {
  if (!env.S3_BUCKET) return localDiskStorage({ dir: env.UPLOADS_DIR ?? '.data/uploads' });
  return s3Storage({
    bucket: env.S3_BUCKET,
    ...(env.S3_REGION ? { region: env.S3_REGION } : {}),
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID ?? '', secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '' }
  });
}

/** Deleting moves an entry to the trash. What nobody restores is deleted for good after 30 days. */
const trash = { retentionDays: 30 };

/** Editors can plan when a language goes on the site and when it is taken off again. */
const versions = { drafts: { schedule: true }, maxPerDoc: 50 };

/** The live preview address of a page: public pages are prerendered, so drafts are shown under /preview. */
const path = (/** @type {string | null} */ locale, /** @type {string} */ rest) => `${locale === 'ar' ? '/ar' : ''}/preview${rest}`;

const breakpoints = [
  { label: 'Mobile', width: 375, height: 667 },
  { label: 'Tablet', width: 768, height: 1024 }
];

/** A mineral, in milligrams per litre. Plain number fields, so products can be filtered and sorted by them. */
const mineral = (/** @type {string} */ name, /** @type {string} */ en, /** @type {string} */ ar) => ({
  name,
  type: 'number',
  min: 0,
  max: 5000,
  label: { en, ar },
  admin: { width: '50%' }
});

/** Media holds pictures and PDF files; each field offers only the kind it can show. */
const pictures = { mimeType: { like: 'image/' } };
const pdfs = { mimeType: { equals: 'application/pdf' } };

/** Navigation headings in the admin panel. */
const groups = {
  site: { en: 'Website', ar: 'الموقع' },
  catalogue: { en: 'Waters', ar: 'المياه' },
  people: { en: 'People', ar: 'الأشخاص' }
};

const textFeatures = { headings: [2, 3], internalLinks: ['pages', 'insights', 'products'], uploads: ['media'] };

/** Minutes needed to read an article, worked out whenever it is saved, in the language being saved. */
function setReadingTime(/** @type {{ data: any }} */ { data }) {
  const words = richTextToPlainText(data.body).split(/\s+/).filter(Boolean).length;
  return { ...data, readingMinutes: Math.max(1, Math.ceil(words / 200)) };
}

/** A link shown as a button. */
const linkFields = [
  { name: 'linkLabel', type: 'text', label: { en: 'Button text', ar: 'نص الزر' }, maxLength: 40 },
  {
    name: 'linkHref',
    type: 'text',
    label: { en: 'Button link', ar: 'رابط الزر' },
    admin: { placeholder: '/products', description: { en: 'A path on this site, without /ar.', ar: 'مسار على هذا الموقع، بدون ‎/ar.' } },
    validate: isSitePath
  }
];

/**
 * A link in the menu or footer: where it goes is chosen from a list, and "Custom link" still
 * allows any path or address.
 * @param {number} maxLabel
 */
const linkRowFields = (maxLabel) => [
  { name: 'label', type: 'text', required: true, maxLength: maxLabel, label: { en: 'Label', ar: 'النص' } },
  {
    name: 'linkTo',
    type: 'select',
    required: true,
    defaultValue: 'entry',
    label: { en: 'Link to', ar: 'الرابط إلى' },
    options: [
      { value: 'home', label: { en: 'Home page', ar: 'الصفحة الرئيسية' } },
      { value: 'products', label: { en: 'Our waters (all products)', ar: 'مياهنا (كل المنتجات)' } },
      { value: 'insights', label: { en: 'Journal (all articles)', ar: 'المجلة (كل المقالات)' } },
      { value: 'entry', label: { en: 'A page, product or article', ar: 'صفحة أو منتج أو مقال' } },
      { value: 'custom', label: { en: 'Custom link', ar: 'رابط مخصص' } }
    ]
  },
  {
    name: 'entry',
    type: 'relationship',
    relationTo: ['pages', 'products', 'insights'],
    label: { en: 'Page, product or article', ar: 'الصفحة أو المنتج أو المقال' },
    admin: { condition: { field: 'linkTo', equals: 'entry' } },
    validate: (/** @type {unknown} */ value, /** @type {any} */ { siblingData }) =>
      siblingData?.linkTo !== 'entry' || Boolean(value) || 'Choose a page, product or article.'
  },
  {
    name: 'href',
    type: 'text',
    label: { en: 'Custom link', ar: 'الرابط المخصص' },
    admin: {
      condition: { field: 'linkTo', equals: 'custom' },
      placeholder: '/about',
      description: {
        en: 'A path on this site without /ar (such as /about), or a full address (https://…).',
        ar: 'مسار على هذا الموقع بدون ‎/ar (مثل ‎/about)، أو عنوان كامل (‎https://…).'
      }
    },
    validate: (/** @type {unknown} */ value, /** @type {any} */ { siblingData }) =>
      siblingData?.linkTo !== 'custom' ? true : value ? isLink(value) : 'Enter a path or an address.'
  },
  { name: 'newTab', type: 'checkbox', label: { en: 'Open in a new tab', ar: 'فتح في علامة تبويب جديدة' } }
];

/**
 * Links saved before `linkTo` existed only had a path: show them as custom links.
 * @param {string} key  the array field that holds the links
 */
const withLinkTypes = (key) => (/** @type {any} */ value) => {
  const fix = (/** @type {any} */ items) =>
    Array.isArray(items) ? items.map((item) => (item && !item.linkTo ? { ...item, linkTo: item.href ? 'custom' : 'entry' } : item)) : items;
  const links = value?.[key];
  if (!links) return value;
  // With locale: 'all', a localized array arrives as { en: [...], ar: [...] }.
  return { ...value, [key]: Array.isArray(links) ? fix(links) : Object.fromEntries(Object.entries(links).map(([k, v]) => [k, fix(v)])) };
};

/** A path on this site, or a web or email address: keeps `javascript:` and other schemes out of links. */
function isLink(/** @type {unknown} */ value) {
  return (
    !value ||
    (typeof value === 'string' && /^(\/(?!\/)|https?:\/\/[^\s]+$|mailto:[^\s]+$)/.test(value.trim())) ||
    'Use a path such as /about, or an address that starts with https://.'
  );
}

/** Only paths on this site: keeps `javascript:` and other schemes out of links. */
function isSitePath(/** @type {unknown} */ value) {
  return !value || (typeof value === 'string' && /^\/(?!\/)/.test(value)) || 'Use a path that starts with one slash, such as /products.';
}

/**
 * Customers choose a new password on the site, not in the admin panel. The token is in the
 * fragment, which browsers do not send, so it stays out of server logs.
 * @param {{ url: string, token: string, locale: string | null }} args
 */
function customerResetEmail({ url, token, locale }) {
  const link = `${new URL(url).origin}${locale === 'ar' ? '/ar' : ''}/reset-password#${token}`;
  return locale === 'ar'
    ? { subject: 'إعادة تعيين كلمة المرور', text: `لاختيار كلمة مرور جديدة، افتح هذا الرابط خلال ساعة:\n${link}\n\nإذا لم تطلب ذلك، فتجاهل هذه الرسالة.` }
    : { subject: 'Reset your password', text: `To choose a new password, open this link within an hour:\n${link}\n\nIf you did not ask for this, ignore this email.` };
}

/**
 * Donations. Exported by this name because the `gluon-payments` command looks for it. Without a
 * Stripe key the test gateway is used, which takes no money, and which production refuses.
 */
export const payments = definePayments({
  gateways: ({ env }) => [
    env.STRIPE_SECRET_KEY
      ? stripe({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '' })
      : testGateway()
  ],
  currencies: { AED: { min: 1000, max: 5_000_000 } }, // in fils: 10 to 50,000 dirhams
  site: 'gluon-springs',
  receipts: { organization: { en: 'Gluon Springs', ar: 'ينابيع غلوون' }, timeZone: 'Asia/Dubai' }
});

export default defineConfig(({ env }) => ({
  secret: env.GLUON_SECRET || (env.NODE_ENV === 'production' ? undefined : 'example-dev-secret-not-for-production-0000'),
  db: database(env),
  localization: {
    locales: [
      { code: 'en', label: 'English' },
      { code: 'ar', label: 'العربية' }
    ],
    defaultLocale: 'en'
  },
  upload: { storage: storage(env) },

  admin: { user: 'users' },

  // Pages are prerendered: after publishing, the running app renders them again (with `gluon start`).
  // Only site content counts: a contact message changes no page.
  rebuild: { inApp: true, collections: ['pages', 'insights', 'products', 'authors', 'media'] },

  collections: [
    {
      slug: 'pages',
      labels: { singular: { en: 'Page', ar: 'صفحة' }, plural: { en: 'Pages', ar: 'الصفحات' } },
      admin: {
        useAsTitle: 'title',
        defaultColumns: ['title', 'slug', 'updatedAt'],
        group: groups.site,
        description: { en: 'Pages built from sections. The page with the slug “home” is the front page.', ar: 'صفحات مبنية من أقسام. الصفحة ذات المعرّف home هي الصفحة الرئيسية.' },
        livePreview: {
          url: (/** @type {any} */ { data, locale }) => path(locale, data.slug === 'home' ? '' : `/${data.slug ?? ''}`),
          breakpoints
        }
      },
      versions,
      trash,
      search: true,
      access: publicContent,
      fields: [
        { name: 'title', type: 'text', required: true, localized: true, maxLength: 120, label: { en: 'Title', ar: 'العنوان' } },
        slugField({ from: 'title' }),
        {
          type: 'tabs',
          tabs: [
            {
              label: { en: 'Content', ar: 'المحتوى' },
              fields: [
                {
                  name: 'layout',
                  type: 'blocks',
                  localized: true, // each language builds its own page
                  label: { en: 'Sections', ar: 'الأقسام' },
                  labels: { singular: { en: 'Section', ar: 'قسم' }, plural: { en: 'Sections', ar: 'الأقسام' } },
                  blocks: [
                    {
                      slug: 'hero',
                      labels: { singular: { en: 'Hero', ar: 'واجهة' }, plural: { en: 'Heroes', ar: 'واجهات' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120, label: { en: 'Heading', ar: 'العنوان' } },
                        { name: 'text', type: 'textarea', maxLength: 300, label: { en: 'Text', ar: 'النص' } },
                        { name: 'image', type: 'upload', relationTo: 'media', filterOptions: pictures, label: { en: 'Picture', ar: 'الصورة' } },
                        {
                          name: 'size',
                          type: 'select',
                          defaultValue: 'short',
                          label: { en: 'Height', ar: 'الارتفاع' },
                          options: [
                            { value: 'tall', label: { en: 'Tall (front page)', ar: 'طويلة (الصفحة الرئيسية)' } },
                            { value: 'short', label: { en: 'Short', ar: 'قصيرة' } }
                          ]
                        },
                        ...linkFields
                      ]
                    },
                    {
                      slug: 'richTextSection',
                      labels: { singular: { en: 'Text', ar: 'نص' }, plural: { en: 'Texts', ar: 'نصوص' } },
                      fields: [
                        { name: 'content', type: 'richText', required: true, features: textFeatures }
                      ]
                    },
                    {
                      slug: 'featureGrid',
                      labels: { singular: { en: 'Feature grid', ar: 'شبكة مزايا' }, plural: { en: 'Feature grids', ar: 'شبكات مزايا' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true },
                        {
                          name: 'items',
                          type: 'array',
                          minRows: 1,
                          maxRows: 6,
                          labels: { singular: { en: 'Feature', ar: 'ميزة' }, plural: { en: 'Features', ar: 'المزايا' } },
                          fields: [
                            { name: 'title', type: 'text', required: true },
                            { name: 'text', type: 'textarea', required: true, maxLength: 300 }
                          ]
                        }
                      ]
                    },
                    {
                      slug: 'productShowcase',
                      labels: { singular: { en: 'Products', ar: 'منتجات' }, plural: { en: 'Products', ar: 'منتجات' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true },
                        { name: 'text', type: 'textarea', maxLength: 300 },
                        {
                          name: 'products',
                          type: 'relationship',
                          relationTo: 'products',
                          hasMany: true,
                          required: true,
                          maxRows: 6,
                          filterOptions: { featured: { equals: true } },
                          admin: { description: { en: 'Only waters marked “Featured” can be chosen.', ar: 'يمكن اختيار المياه المميّزة فقط.' } }
                        }
                      ]
                    },
                    {
                      slug: 'insightsTeaser',
                      labels: { singular: { en: 'Latest insights', ar: 'أحدث المقالات' }, plural: { en: 'Latest insights', ar: 'أحدث المقالات' } },
                      admin: { description: { en: 'Shows the newest published articles.', ar: 'يعرض أحدث المقالات المنشورة.' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true },
                        { name: 'count', type: 'number', integer: true, min: 1, max: 6, defaultValue: 3 }
                      ]
                    },
                    {
                      slug: 'cta',
                      labels: { singular: { en: 'Call to action', ar: 'دعوة إلى إجراء' }, plural: { en: 'Calls to action', ar: 'دعوات إلى إجراء' } },
                      fields: [{ name: 'heading', type: 'text', required: true }, { name: 'text', type: 'textarea', maxLength: 300 }, ...linkFields]
                    },
                    {
                      slug: 'imageText',
                      labels: { singular: { en: 'Picture with text', ar: 'صورة مع نص' }, plural: { en: 'Pictures with text', ar: 'صور مع نص' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        { name: 'text', type: 'richText', required: true, features: { headings: false, internalLinks: ['pages', 'insights', 'products'] } },
                        { name: 'image', type: 'upload', relationTo: 'media', required: true, filterOptions: pictures },
                        {
                          name: 'side',
                          type: 'select',
                          defaultValue: 'end',
                          label: { en: 'Picture position', ar: 'موضع الصورة' },
                          options: [
                            { value: 'start', label: { en: 'Before the text', ar: 'قبل النص' } },
                            { value: 'end', label: { en: 'After the text', ar: 'بعد النص' } }
                          ]
                        },
                        ...linkFields
                      ]
                    },
                    {
                      slug: 'timeline',
                      labels: { singular: { en: 'Timeline', ar: 'خط زمني' }, plural: { en: 'Timelines', ar: 'خطوط زمنية' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        { name: 'text', type: 'textarea', maxLength: 300 },
                        {
                          name: 'look',
                          type: 'select',
                          defaultValue: 'dates',
                          label: { en: 'Look', ar: 'الشكل' },
                          options: [
                            { value: 'dates', label: { en: 'Dates', ar: 'تواريخ' } },
                            { value: 'strata', label: { en: 'Layers of rock', ar: 'طبقات الصخر' } }
                          ]
                        },
                        {
                          name: 'steps',
                          type: 'array',
                          minRows: 2,
                          maxRows: 8,
                          labels: { singular: { en: 'Step', ar: 'خطوة' }, plural: { en: 'Steps', ar: 'الخطوات' } },
                          fields: [
                            { name: 'marker', type: 'text', required: true, maxLength: 20, label: { en: 'Year or depth', ar: 'السنة أو العمق' } },
                            { name: 'title', type: 'text', required: true, maxLength: 80 },
                            { name: 'text', type: 'textarea', required: true, maxLength: 300 }
                          ]
                        }
                      ]
                    },
                    {
                      slug: 'comparison',
                      labels: { singular: { en: 'Comparison table', ar: 'جدول مقارنة' }, plural: { en: 'Comparison tables', ar: 'جداول مقارنة' } },
                      admin: { description: { en: 'Values come from the products, so they are always current.', ar: 'تأتي القيم من المنتجات، فهي محدّثة دائماً.' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        { name: 'text', type: 'textarea', maxLength: 300 },
                        { name: 'products', type: 'relationship', relationTo: 'products', hasMany: true, required: true, minRows: 2, maxRows: 8 },
                        {
                          name: 'minerals',
                          type: 'select',
                          hasMany: true,
                          required: true,
                          maxRows: 5,
                          defaultValue: ['calcium', 'magnesium', 'sodium'],
                          options: ['calcium', 'magnesium', 'sodium', 'potassium', 'bicarbonate', 'sulfate', 'chloride', 'silica']
                        }
                      ]
                    },
                    {
                      slug: 'statistics',
                      labels: { singular: { en: 'Figures', ar: 'أرقام' }, plural: { en: 'Figures', ar: 'أرقام' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        { name: 'text', type: 'textarea', maxLength: 300 },
                        {
                          name: 'items',
                          type: 'array',
                          minRows: 2,
                          maxRows: 4,
                          labels: { singular: { en: 'Figure', ar: 'رقم' }, plural: { en: 'Figures', ar: 'أرقام' } },
                          fields: [
                            { name: 'value', type: 'text', required: true, maxLength: 12 },
                            { name: 'label', type: 'text', required: true, maxLength: 90 }
                          ]
                        },
                        { name: 'file', type: 'upload', relationTo: 'media', filterOptions: pdfs, label: { en: 'File to download (PDF)', ar: 'ملف للتنزيل (PDF)' } }
                      ]
                    },
                    {
                      slug: 'quote',
                      labels: { singular: { en: 'Quote', ar: 'اقتباس' }, plural: { en: 'Quotes', ar: 'اقتباسات' } },
                      fields: [
                        { name: 'text', type: 'textarea', required: true, maxLength: 300 },
                        { name: 'name', type: 'text', required: true, maxLength: 80 },
                        { name: 'role', type: 'text', maxLength: 120 }
                      ]
                    },
                    {
                      slug: 'gallery',
                      labels: { singular: { en: 'Gallery', ar: 'معرض صور' }, plural: { en: 'Galleries', ar: 'معارض صور' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        { name: 'images', type: 'upload', relationTo: 'media', hasMany: true, required: true, minRows: 2, maxRows: 8, filterOptions: pictures }
                      ]
                    },
                    {
                      slug: 'faq',
                      labels: { singular: { en: 'Questions and answers', ar: 'أسئلة وأجوبة' }, plural: { en: 'Questions and answers', ar: 'أسئلة وأجوبة' } },
                      fields: [
                        { name: 'heading', type: 'text', required: true, maxLength: 120 },
                        {
                          name: 'items',
                          type: 'array',
                          minRows: 1,
                          maxRows: 20,
                          labels: { singular: { en: 'Question', ar: 'سؤال' }, plural: { en: 'Questions', ar: 'الأسئلة' } },
                          fields: [
                            { name: 'question', type: 'text', required: true, maxLength: 160 },
                            { name: 'answer', type: 'richText', required: true, features: { headings: false, internalLinks: ['pages', 'insights', 'products'] } }
                          ]
                        }
                      ]
                    },
                    {
                      slug: 'contactForm',
                      labels: { singular: { en: 'Contact form', ar: 'نموذج اتصال' }, plural: { en: 'Contact forms', ar: 'نماذج اتصال' } },
                      admin: { description: { en: 'Messages arrive under “Contact messages”.', ar: 'تصل الرسائل إلى «رسائل الاتصال».' } },
                      fields: [
                        { name: 'heading', type: 'text', maxLength: 120, label: { en: 'Heading', ar: 'العنوان' } },
                        { name: 'text', type: 'textarea', maxLength: 300, label: { en: 'Introduction', ar: 'المقدمة' } },
                        { name: 'buttonLabel', type: 'text', maxLength: 40, label: { en: 'Button text', ar: 'نص الزر' }, admin: { description: { en: 'Defaults to “Send message”.', ar: 'الافتراضي: «إرسال الرسالة».' } } },
                        { name: 'successMessage', type: 'textarea', maxLength: 200, label: { en: 'Thank-you message', ar: 'رسالة الشكر' }, admin: { description: { en: 'Shown after the message is sent. Has a default text.', ar: 'تظهر بعد إرسال الرسالة. لها نص افتراضي.' } } }
                      ]
                    }
                  ]
                }
              ]
            },
            {
              label: { en: 'Search engines', ar: 'محركات البحث' },
              fields: [
                {
                  name: 'seo',
                  type: 'group',
                  label: { en: 'Search engines', ar: 'محركات البحث' },
                  fields: [
                    { name: 'title', type: 'text', localized: true, maxLength: 70, admin: { description: { en: 'Defaults to the page title.', ar: 'الافتراضي هو عنوان الصفحة.' } } },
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
      slug: 'insights',
      labels: { singular: { en: 'Insight', ar: 'مقال' }, plural: { en: 'Insights', ar: 'المقالات' } },
      admin: {
        useAsTitle: 'title',
        defaultColumns: ['title', 'category', 'author', 'publishedAt'],
        group: groups.site,
        listSearchableFields: ['title', 'excerpt'],
        livePreview: { url: (/** @type {any} */ { data, locale }) => path(locale, `/insights/${data.slug ?? ''}`), breakpoints }
      },
      versions,
      trash,
      search: true,
      defaultSort: '-publishedAt',
      access: publicContent,
      hooks: { beforeChange: [setReadingTime] },
      fields: [
        { name: 'title', type: 'text', required: true, localized: true, maxLength: 140, label: { en: 'Title', ar: 'العنوان' } },
        slugField({ from: 'title' }),
        {
          type: 'tabs',
          tabs: [
            {
              label: { en: 'Article', ar: 'المقال' },
              fields: [
                { name: 'excerpt', type: 'textarea', required: true, localized: true, maxLength: 240, label: { en: 'Summary', ar: 'الملخص' } },
                { name: 'body', type: 'richText', required: true, localized: true, label: { en: 'Article', ar: 'نص المقال' }, features: textFeatures }
              ]
            },
            {
              label: { en: 'Read next', ar: 'اقرأ أيضاً' },
              fields: [
                {
                  name: 'related',
                  type: 'relationship',
                  relationTo: 'insights',
                  hasMany: true,
                  maxRows: 3,
                  label: { en: 'Related articles', ar: 'مقالات ذات صلة' },
                  // An article cannot recommend itself.
                  filterOptions: (/** @type {any} */ { data }) => (data?.slug ? { slug: { not_equals: data.slug } } : true)
                }
              ]
            }
          ]
        },
        {
          name: 'category',
          type: 'select',
          required: true,
          index: true,
          label: { en: 'Category', ar: 'الفئة' },
          options: [
            { value: 'news', label: { en: 'News', ar: 'أخبار' } },
            { value: 'science', label: { en: 'Water science', ar: 'علوم المياه' } },
            { value: 'sustainability', label: { en: 'Sustainability', ar: 'الاستدامة' } }
          ],
          admin: { position: 'sidebar' }
        },
        { name: 'publishedAt', type: 'date', required: true, label: { en: 'Date', ar: 'التاريخ' }, admin: { position: 'sidebar' } },
        { name: 'author', type: 'relationship', relationTo: 'authors', label: { en: 'Author', ar: 'الكاتب' }, admin: { position: 'sidebar' } },
        {
          name: 'readingMinutes',
          type: 'number',
          integer: true,
          localized: true,
          label: { en: 'Reading time (minutes)', ar: 'مدة القراءة (بالدقائق)' },
          admin: { position: 'sidebar', readOnly: true, description: { en: 'Worked out when the article is saved.', ar: 'تُحسب عند حفظ المقال.' } }
        },
        { name: 'coverImage', type: 'upload', relationTo: 'media', filterOptions: pictures, label: { en: 'Cover image', ar: 'صورة الغلاف' }, admin: { position: 'sidebar' } }
      ]
    },
    {
      slug: 'authors',
      labels: { singular: { en: 'Author', ar: 'كاتب' }, plural: { en: 'Authors', ar: 'الكتّاب' } },
      admin: { useAsTitle: 'name', defaultColumns: ['name', 'role'], group: groups.people },
      trash,
      access: publicContent,
      fields: [
        { name: 'name', type: 'text', required: true, localized: true, maxLength: 80, label: { en: 'Name', ar: 'الاسم' } },
        { name: 'role', type: 'text', required: true, localized: true, maxLength: 80, label: { en: 'Role', ar: 'الدور' } },
        { name: 'bio', type: 'textarea', localized: true, maxLength: 300, label: { en: 'About', ar: 'نبذة' } }
      ]
    },
    {
      slug: 'products',
      labels: { singular: { en: 'Product', ar: 'منتج' }, plural: { en: 'Products', ar: 'المنتجات' } },
      admin: {
        useAsTitle: 'title',
        defaultColumns: ['title', 'range', 'minerals.calcium', 'minerals.sodium', 'tds'],
        group: groups.catalogue,
        description: { en: 'Mineral values are in milligrams per litre.', ar: 'قيم المعادن بالمليغرام لكل لتر.' }
      },
      trash,
      // The range is searched by its name in each language. The internal notes could not be added here:
      // Gluon does not index fields that not everybody may read.
      search: { fields: ['summary', 'description', 'pairsWith', 'range'] },
      defaultSort: 'title',
      access: publicContent,
      fields: [
        { name: 'title', type: 'text', required: true, localized: true, maxLength: 80, label: { en: 'Name', ar: 'الاسم' } },
        slugField({ from: 'title' }),
        {
          name: 'range',
          type: 'select',
          required: true,
          index: true,
          label: { en: 'Range', ar: 'المجموعة' },
          options: [
            { value: 'still', label: { en: 'Still', ar: 'مياه ساكنة' } },
            { value: 'sparkling', label: { en: 'Sparkling', ar: 'مياه فوارة' } },
            { value: 'mineral-rich', label: { en: 'Mineral-rich', ar: 'غنية بالمعادن' } }
          ],
          admin: { position: 'sidebar' }
        },
        { name: 'featured', type: 'checkbox', label: { en: 'Featured', ar: 'مميّز' }, admin: { position: 'sidebar' } },
        { name: 'image', type: 'upload', relationTo: 'media', filterOptions: pictures, label: { en: 'Image', ar: 'الصورة' }, admin: { position: 'sidebar', description: { en: 'A bottle on a transparent background.', ar: 'زجاجة على خلفية شفافة.' } } },
        {
          name: 'colour',
          type: 'select',
          required: true,
          defaultValue: 'lake',
          label: { en: 'Colour', ar: 'اللون' },
          options: [
            { value: 'sky', label: { en: 'Sky blue', ar: 'أزرق سماوي' } },
            { value: 'lake', label: { en: 'Lake green', ar: 'أخضر البحيرة' } },
            { value: 'pine', label: { en: 'Pine', ar: 'صنوبري' } },
            { value: 'moss', label: { en: 'Moss', ar: 'طحلبي' } },
            { value: 'plum', label: { en: 'Plum', ar: 'برقوقي' } },
            { value: 'rust', label: { en: 'Rust', ar: 'صدئي' } }
          ],
          admin: { position: 'sidebar' }
        },
        {
          // Only signed-in staff can read or change this: visitors and the public API never see it.
          name: 'internalNotes',
          type: 'textarea',
          label: { en: 'Internal notes', ar: 'ملاحظات داخلية' },
          access: { read: isEditor, create: isEditor, update: isEditor },
          admin: { position: 'sidebar', description: { en: 'Only staff can see these.', ar: 'لا يراها إلا الموظفون.' } }
        },
        {
          type: 'tabs',
          tabs: [
            {
              label: { en: 'Description', ar: 'الوصف' },
              fields: [
                { name: 'summary', type: 'textarea', required: true, localized: true, maxLength: 240, label: { en: 'Summary', ar: 'الملخص' } },
                { name: 'description', type: 'richText', localized: true, label: { en: 'Description', ar: 'الوصف' }, features: { headings: [2, 3], internalLinks: ['insights', 'pages'] } },
                {
                  type: 'collapsible',
                  label: { en: 'At the table', ar: 'على المائدة' },
                  fields: [
                    { name: 'servingTemperature', type: 'number', min: 0, max: 25, label: { en: 'Serve at (°C)', ar: 'تُقدّم عند (°م)' } },
                    { name: 'pairsWith', type: 'text', localized: true, maxLength: 160, label: { en: 'Goes well with', ar: 'تناسب' } }
                  ]
                }
              ]
            },
            {
              label: { en: 'Analysis', ar: 'التحليل' },
              fields: [
                {
                  name: 'minerals',
                  type: 'group',
                  label: { en: 'Minerals (mg/L)', ar: 'المعادن (ملغم/لتر)' },
                  fields: [
                    { type: 'row', fields: [mineral('calcium', 'Calcium', 'الكالسيوم'), mineral('magnesium', 'Magnesium', 'المغنيسيوم')] },
                    { type: 'row', fields: [mineral('sodium', 'Sodium', 'الصوديوم'), mineral('potassium', 'Potassium', 'البوتاسيوم')] },
                    { type: 'row', fields: [mineral('bicarbonate', 'Bicarbonate', 'البيكربونات'), mineral('sulfate', 'Sulfate', 'الكبريتات')] },
                    { type: 'row', fields: [mineral('chloride', 'Chloride', 'الكلوريد'), mineral('nitrate', 'Nitrate', 'النترات')] },
                    { type: 'row', fields: [mineral('fluoride', 'Fluoride', 'الفلوريد'), mineral('silica', 'Silica', 'السيليكا')] }
                  ]
                },
                {
                  type: 'row',
                  fields: [
                    { name: 'tds', type: 'number', min: 0, max: 20000, label: { en: 'Total dissolved solids (mg/L)', ar: 'إجمالي الأملاح الذائبة (ملغم/لتر)' }, admin: { width: '50%' } },
                    { name: 'ph', type: 'number', min: 0, max: 14, label: { en: 'pH', ar: 'الأس الهيدروجيني (pH)' }, admin: { width: '50%' } }
                  ]
                },
                {
                  type: 'row',
                  fields: [
                    { name: 'sourceDepth', type: 'number', min: 0, max: 2000, label: { en: 'Depth of the source (m)', ar: 'عمق المصدر (م)' }, admin: { width: '50%' } },
                    { name: 'sampledOn', type: 'date', label: { en: 'Sampled on', ar: 'تاريخ أخذ العينة' }, admin: { width: '50%' } }
                  ]
                },
                { name: 'labReport', type: 'upload', relationTo: 'media', filterOptions: pdfs, label: { en: 'Laboratory report (PDF)', ar: 'تقرير المختبر (PDF)' } }
              ]
            },
            {
              label: { en: 'Bottles', ar: 'العبوات' },
              fields: [
                {
                  name: 'sizes',
                  type: 'array',
                  label: { en: 'Bottle sizes', ar: 'أحجام العبوات' },
                  labels: { singular: { en: 'Size', ar: 'حجم' }, plural: { en: 'Sizes', ar: 'الأحجام' } },
                  fields: [
                    { name: 'litres', type: 'number', required: true, min: 0.1, max: 20, label: { en: 'Litres', ar: 'لتر' } },
                    { name: 'packOf', type: 'number', integer: true, min: 1, label: { en: 'Bottles per pack', ar: 'عدد العبوات في الحزمة' } }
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
      labels: { singular: { en: 'Media', ar: 'وسائط' }, plural: { en: 'Media', ar: 'الوسائط' } },
      admin: { useAsTitle: 'alt', listSearchableFields: ['alt', 'filename'], group: groups.site },
      trash,
      search: true, // for the search box in the admin
      access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
      upload: {
        folders: true,
        mimeTypes: ['image/*', 'application/pdf'],
        // Sizes with a width and a height are cropped around the picture's focal point.
        imageSizes: [
          { name: 'thumbnail', width: 400, height: 300 },
          { name: 'card', width: 800, height: 600 },
          { name: 'portrait', width: 640, height: 800 },
          { name: 'wide', width: 1680, height: 720 },
          { name: 'medium', width: 1024 },
          { name: 'large', width: 1920 }
        ]
      },
      fields: [
        {
          name: 'alt',
          type: 'text',
          required: true,
          localized: true,
          label: { en: 'Alternative text', ar: 'النص البديل' },
          admin: { description: { en: 'Describe the image for people who cannot see it.', ar: 'صف الصورة لمن لا يستطيع رؤيتها.' } }
        }
      ]
    },
    {
      slug: 'messages',
      labels: { singular: { en: 'Message', ar: 'رسالة' }, plural: { en: 'Contact messages', ar: 'رسائل الاتصال' } },
      admin: { group: groups.people, useAsTitle: 'subject', defaultColumns: ['subject', 'name', 'email', 'createdAt'], listSearchableFields: ['subject', 'name', 'email'] },
      trash,
      // Visitors can send a message but never read one.
      access: { read: isEditor, create: anyone, update: isEditor, delete: isAdmin },
      fields: [
        { name: 'name', type: 'text', required: true, maxLength: 120, label: { en: 'Name', ar: 'الاسم' } },
        { name: 'email', type: 'email', required: true, label: { en: 'Email', ar: 'البريد الإلكتروني' } },
        { name: 'subject', type: 'text', required: true, maxLength: 200, label: { en: 'Subject', ar: 'الموضوع' } },
        { name: 'message', type: 'textarea', required: true, maxLength: 5000, label: { en: 'Message', ar: 'الرسالة' } }
      ]
    },
    {
      slug: 'users',
      labels: { singular: { en: 'User', ar: 'مستخدم' }, plural: { en: 'Users', ar: 'المستخدمون' } },
      auth: true,
      admin: { useAsTitle: 'name', defaultColumns: ['name', 'email', 'roles'], group: groups.people },
      access: {
        read: isEditor,
        create: isAdmin,
        update: (/** @type {any} */ { user }) => isAdmin({ user }) || (user ? { id: { equals: user.id } } : false),
        delete: isAdmin
      },
      fields: [
        { name: 'name', type: 'text', required: true, label: { en: 'Name', ar: 'الاسم' } },
        {
          name: 'roles',
          type: 'select',
          hasMany: true,
          label: { en: 'Roles', ar: 'الأدوار' },
          options: [
            { value: 'admin', label: { en: 'Administrator', ar: 'مدير' } },
            { value: 'editor', label: { en: 'Editor', ar: 'محرر' } }
          ],
          access: { create: isAdmin, update: isAdmin } // nobody can make themselves an administrator
        }
      ]
    },
    {
      // Site visitors. Separate from the staff `users` collection and has no admin access.
      slug: 'customers',
      labels: { singular: { en: 'Customer', ar: 'عميل' }, plural: { en: 'Customers', ar: 'العملاء' } },
      auth: { forgotPassword: { generateEmail: customerResetEmail } },
      admin: { group: groups.people, useAsTitle: 'name', defaultColumns: ['name', 'email', 'createdAt'], listSearchableFields: ['name', 'email'] },
      access: {
        read: (/** @type {any} */ { user }) => isEditor({ user }) || (user?.collection === 'customers' ? { id: { equals: user.id } } : false),
        create: anyone, // public sign-up
        update: (/** @type {any} */ { user }) => isEditor({ user }) || (user?.collection === 'customers' ? { id: { equals: user.id } } : false),
        delete: isAdmin
      },
      fields: [
        { name: 'name', type: 'text', required: true, maxLength: 120, label: { en: 'Name', ar: 'الاسم' } },
        { name: 'favorites', type: 'relationship', relationTo: 'products', hasMany: true, label: { en: 'Favorite products', ar: 'المنتجات المفضلة' } }
      ]
    },
    ...payments.collections
  ],

  globals: [
    {
      slug: 'navigation',
      label: { en: 'Navigation', ar: 'قائمة التنقل' },
      access: { read: anyone, update: isEditor },
      hooks: {
        afterRead: [({ doc }) => withLinkTypes('items')(doc)],
        beforeValidate: [({ data }) => withLinkTypes('items')(data)]
      },
      fields: [
        {
          name: 'items',
          type: 'array',
          localized: true,
          maxRows: 8,
          label: { en: 'Links', ar: 'الروابط' },
          labels: { singular: { en: 'Link', ar: 'رابط' }, plural: { en: 'Links', ar: 'الروابط' } },
          fields: linkRowFields(30)
        }
      ]
    },
    {
      slug: 'footer',
      label: { en: 'Footer', ar: 'تذييل الصفحة' },
      access: { read: anyone, update: isEditor },
      hooks: {
        afterRead: [({ doc }) => withLinkTypes('links')(doc)],
        beforeValidate: [({ data }) => withLinkTypes('links')(data)]
      },
      fields: [
        { name: 'text', type: 'textarea', localized: true, maxLength: 300 },
        {
          name: 'links',
          type: 'array',
          localized: true,
          maxRows: 8,
          label: { en: 'Links', ar: 'الروابط' },
          labels: { singular: { en: 'Link', ar: 'رابط' }, plural: { en: 'Links', ar: 'الروابط' } },
          fields: linkRowFields(40)
        },
        { name: 'legal', type: 'text', localized: true, maxLength: 160, label: { en: 'Legal line', ar: 'السطر القانوني' } }
      ]
    },
    {
      // `siteSettings` in code would be a table name with capitals, so slugs are kebab-case.
      slug: 'site-settings',
      label: { en: 'Site settings', ar: 'إعدادات الموقع' },
      access: { read: anyone, update: isAdmin },
      fields: [
        { name: 'siteName', type: 'text', required: true, localized: true, label: { en: 'Site name', ar: 'اسم الموقع' } },
        { name: 'description', type: 'textarea', localized: true, maxLength: 160, label: { en: 'Default description for search engines', ar: 'الوصف الافتراضي لمحركات البحث' } },
        { name: 'contactEmail', type: 'email', label: { en: 'Contact email', ar: 'البريد الإلكتروني للتواصل' } },
        { name: 'address', type: 'textarea', localized: true, maxLength: 200, label: { en: 'Address', ar: 'العنوان' } },
        { name: 'openingHours', type: 'textarea', localized: true, maxLength: 200, label: { en: 'Opening hours', ar: 'ساعات العمل' } },
        {
          name: 'notice',
          type: 'group',
          label: { en: 'Notice above the menu', ar: 'إشعار أعلى القائمة' },
          fields: [
            { name: 'show', type: 'checkbox', label: { en: 'Show a notice on every page', ar: 'إظهار إشعار في كل الصفحات' } },
            { name: 'text', type: 'text', localized: true, maxLength: 160, label: { en: 'Text', ar: 'النص' }, admin: { condition: { field: 'show', equals: true } } }
          ]
        }
      ]
    }
  ]
}));
