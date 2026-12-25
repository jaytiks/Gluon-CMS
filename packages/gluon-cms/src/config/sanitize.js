import { ConfigError } from '../errors.js';
import { FIELD_KEYS, FIELD_TYPES, TITLE_TYPES, dataFields, isLayoutField } from '../fields/index.js';
import { isPlainObject, toLabel } from '../utils/index.js';
import { DEFAULT_MIME_TYPES, FILE_TYPES_BY_MIME, expandMimeTypes } from '../uploads/types.js';
import { SIZE_FORMAT_NAMES } from '../uploads/images.js';
import { localDiskStorage } from '../uploads/storage.js';
import { folderCollectionInput, folderField, folderSlug } from './folders.js';
import { DEFAULT_FEATURES, FEATURE_KEYS } from '../richtext/schema.js';
import { checkProductionConfig } from './production.js';
import { sanitizeRateLimit } from '../auth/rate-limit-config.js';
import { sanitizeTrustedProxies } from '../http/client-address.js';
import { auditCollections, sanitizeAudit } from '../audit/config.js';
import { sanitizeRebuild } from '../rebuild/index.js';
import { holdsText, isSearchable } from '../search/extract.js';

const TOP_LEVEL_KEYS = [
  'secret',
  'serverURL',
  'db',
  'routes',
  'localization',
  'admin',
  'upload',
  'email',
  'collections',
  'globals',
  'typescript',
  'maxDepth',
  'defaultDepth',
  'cors',
  'rateLimit',
  'trustedProxies',
  'audit',
  'rebuild',
  'scheduler',
  'plugins',
  'custom'
];
const COLLECTION_KEYS = [
  'slug',
  'labels',
  'fields',
  'access',
  'hooks',
  'admin',
  'auth',
  'upload',
  'versions',
  'trash',
  'search',
  'defaultSort',
  'rebuild',
  'custom'
];
const GLOBAL_KEYS = ['slug', 'label', 'fields', 'access', 'hooks', 'admin', 'versions', 'custom'];
const COLLECTION_ACCESS = ['read', 'create', 'update', 'delete', 'admin', 'readVersions'];
const GLOBAL_ACCESS = ['read', 'update', 'readVersions'];
const COLLECTION_HOOKS = [
  'beforeValidate',
  'beforeChange',
  'afterChange',
  'beforeDelete',
  'afterDelete',
  'afterRestore',
  'afterRead'
];
const GLOBAL_HOOKS = ['beforeValidate', 'beforeChange', 'afterChange', 'afterRead'];
const FIELD_ACCESS = ['read', 'create', 'update'];

const SLUG_RE = /^[a-z][a-z0-9-]*$/;
const FIELD_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const BLOCK_SLUG_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const LOCALE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const RESERVED_SLUGS = new Set(['globals', 'preview', 'access', 'admin', 'api']);
const RESERVED_TOP_FIELDS = new Set(['id', 'createdAt', 'updatedAt']);
const RESERVED_ROW_FIELDS = new Set(['id', 'blockType', 'blockName']);
const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb']);

/** Default access: only logged-in users. Public access is always an explicit choice. */
export const isLoggedIn = ({ user }) => Boolean(user);

/**
 * Check a user config and fill in defaults. Throws one ConfigError listing every problem.
 * @param {Record<string, any>} input  the object returned by the user's config (function already called)
 * @param {{ env?: Record<string, string | undefined>, building?: boolean, cli?: boolean }} [options]
 *   building: SvelteKit is building the app; the secret is only needed when the server runs.
 *   cli: run by the `gluon` command line (see checkProductionConfig).
 */
export function sanitizeConfig(input, options = {}) {
  const env = options.env ?? {};
  /** @type {string[]} */
  const problems = [];
  const problem = (/** @type {string} */ where, /** @type {string} */ msg) =>
    problems.push(where ? `${where}: ${msg}` : msg);

  if (!isPlainObject(input)) throw new ConfigError(['The config must be an object.']);
  unknownKeys(input, TOP_LEVEL_KEYS, 'config', problem);

  // --- secret -----------------------------------------------------------------------------------
  const production = env.NODE_ENV === 'production';
  if (input.secret !== undefined && typeof input.secret !== 'string') {
    problem('secret', 'must be a string.');
  } else if (production && !options.building && (!input.secret || input.secret.length < 32)) {
    problem('secret', 'is required in production and must be at least 32 characters long.');
  }
  // Production-only rules (strong secrets, HTTPS, no development conveniences): production.js.
  if (production && !options.building) checkProductionConfig(input, env, problem, { cli: options.cli });

  // --- database ---------------------------------------------------------------------------------
  if (!input.db || typeof input.db.init !== 'function') {
    problem('db', 'is required: pass a database adapter such as sqliteAdapter({ url }).');
  }

  // --- localization -----------------------------------------------------------------------------
  let localization = null;
  if (input.localization !== undefined && input.localization !== false) {
    localization = sanitizeLocalization(input.localization, problem);
  }

  if (input.plugins !== undefined) problem('plugins', 'plugins are not supported yet.');

  // The audit log (and its system collection, when it is stored in the database).
  const audit = sanitizeAudit(input.audit, { env, problem });
  const collectionsInput = Array.isArray(input.collections ?? [])
    ? [...(input.collections ?? []), ...auditCollections(audit)]
    : input.collections;
  const globalsInput = input.globals ?? [];
  if (!Array.isArray(collectionsInput)) problem('collections', 'must be an array.');
  if (!Array.isArray(globalsInput)) problem('globals', 'must be an array.');

  // Slugs first, so relationship targets can be checked while sanitizing fields.
  const slugs = new Set();
  /** @type {Map<string, any>} */
  const collectionInputs = new Map();
  for (const [i, c] of (Array.isArray(collectionsInput) ? collectionsInput : []).entries()) {
    const where = `collections[${i}]`;
    if (!isPlainObject(c)) {
      problem(where, 'must be an object.');
      continue;
    }
    checkSlug(c.slug, where, slugs, problem);
    if (typeof c.slug === 'string') collectionInputs.set(c.slug, c);
  }
  for (const [i, g] of (Array.isArray(globalsInput) ? globalsInput : []).entries()) {
    const where = `globals[${i}]`;
    if (!isPlainObject(g)) {
      problem(where, 'must be an object.');
      continue;
    }
    checkSlug(g.slug, where, slugs, problem);
  }

  // Upload collections with folders get a collection for them (see config/folders.js).
  /** @type {Map<any, any>} */
  const folderInputs = new Map();
  for (const [i, c] of (Array.isArray(collectionsInput) ? collectionsInput : []).entries()) {
    if (!isPlainObject(c) || typeof c.slug !== 'string' || c.upload?.folders !== true) continue;
    const slug = folderSlug(c.slug);
    if (slugs.has(slug)) {
      problem(`collections[${i}] (${c.slug}).upload.folders`, `needs the slug "${slug}", which is already used.`);
      continue;
    }
    slugs.add(slug);
    folderInputs.set(c, folderCollectionInput(c));
    collectionInputs.set(slug, folderInputs.get(c));
  }

  const topUpload = sanitizeTopUpload(input.upload, problem);
  const ctx = { problem, collectionInputs, localized: Boolean(localization), topUpload };

  // --- email, CORS, rate limits ---------------------------------------------------------------
  const email = sanitizeEmail(input.email, problem);
  const cors = sanitizeCors(input.cors, problem);
  const rateLimit = sanitizeRateLimit(input.rateLimit, problem);
  const trustedProxies = sanitizeTrustedProxies(input.trustedProxies, problem);

  const collections = [];
  for (const [i, c] of (Array.isArray(collectionsInput) ? collectionsInput : []).entries()) {
    if (!isPlainObject(c)) continue;
    const folders = folderInputs.get(c);
    if (folders) collections.push({ ...sanitizeCollection(folders, `collections[${i}] (${folders.slug})`, ctx), folderOf: c.slug });
    collections.push(sanitizeCollection(c, `collections[${i}] (${c.slug})`, ctx));
  }
  const globals = [];
  for (const [i, g] of (Array.isArray(globalsInput) ? globalsInput : []).entries()) {
    if (!isPlainObject(g)) continue;
    globals.push(sanitizeGlobal(g, `globals[${i}] (${g.slug})`, ctx));
  }

  const maxDepth = input.maxDepth ?? 3;
  const defaultDepth = input.defaultDepth ?? 1;
  if (!Number.isInteger(maxDepth) || maxDepth < 0) problem('maxDepth', 'must be a whole number ≥ 0.');
  if (!Number.isInteger(defaultDepth) || defaultDepth < 0 || defaultDepth > maxDepth) {
    problem('defaultDepth', 'must be a whole number between 0 and maxDepth.');
  }

  // --- admin user collection -----------------------------------------------------------------
  const authSlugs = collections.filter((c) => c.auth).map((c) => c.slug);
  if (input.admin !== undefined && !isPlainObject(input.admin)) problem('admin', 'must be an object.');
  const adminUser = input.admin?.user ?? authSlugs[0] ?? null;
  if (input.admin?.user !== undefined && !authSlugs.includes(input.admin.user)) {
    problem('admin.user', `"${input.admin.user}" must be the slug of a collection with auth enabled.`);
  }
  const adminLanguage = input.admin?.language ?? 'en';
  if (!['en', 'ar'].includes(adminLanguage)) problem('admin.language', 'must be "en" or "ar" (the languages the admin panel is translated into).');

  // The REST API answers at /search.
  if (collections.some((c) => c.search) && slugs.has('search')) {
    problem('search', 'the slug "search" is reserved when a collection has search.');
  }

  const rebuild = sanitizeRebuild(input.rebuild, { problem, collections, globals });

  const scheduler = sanitizeScheduler(input.scheduler, problem);

  if (problems.length) throw new ConfigError(problems);

  return {
    secret: input.secret ?? null,
    serverURL: input.serverURL ?? null,
    db: input.db,
    routes: { admin: '/admin', api: '/api', ...(input.routes ?? {}) },
    localization,
    admin: { ...(input.admin ?? {}), user: adminUser, language: adminLanguage },
    upload: topUpload,
    email,
    typescript: sanitizeTypescript(input.typescript, problem),
    cors,
    rateLimit,
    trustedProxies,
    audit,
    rebuild,
    scheduler,
    maxDepth,
    defaultDepth,
    custom: input.custom ?? {},
    collections,
    globals,
    collectionsBySlug: new Map(collections.map((c) => [c.slug, c])),
    globalsBySlug: new Map(globals.map((g) => [g.slug, g]))
  };
}

/** @typedef {ReturnType<typeof sanitizeConfig>} SanitizedConfig */

function sanitizeLocalization(input, problem) {
  if (!isPlainObject(input)) {
    problem('localization', 'must be an object with locales and defaultLocale.');
    return null;
  }
  unknownKeys(input, ['locales', 'defaultLocale', 'fallback'], 'localization', problem);
  const locales = [];
  if (!Array.isArray(input.locales) || input.locales.length === 0) {
    problem('localization.locales', 'must be a non-empty array.');
  } else {
    const seen = new Set();
    for (const [i, l] of input.locales.entries()) {
      const loc = typeof l === 'string' ? { code: l } : l;
      const where = `localization.locales[${i}]`;
      if (!isPlainObject(loc) || typeof loc.code !== 'string' || !LOCALE_RE.test(loc.code)) {
        problem(where, 'needs a valid language code such as "en" or "ar".');
        continue;
      }
      if (loc.code === 'all') problem(where, '"all" is reserved.');
      if (seen.has(loc.code)) problem(where, `duplicate locale "${loc.code}".`);
      seen.add(loc.code);
      if (loc.dir !== undefined && loc.dir !== 'ltr' && loc.dir !== 'rtl') {
        problem(where, 'dir must be "ltr" or "rtl".');
      }
      const lang = loc.code.split('-')[0];
      locales.push({
        code: loc.code,
        label: loc.label ?? loc.code,
        dir: loc.dir ?? (RTL_LANGUAGES.has(lang) ? 'rtl' : 'ltr')
      });
    }
  }
  const codes = locales.map((l) => l.code);
  const defaultLocale = input.defaultLocale ?? codes[0];
  if (codes.length && !codes.includes(defaultLocale)) {
    problem('localization.defaultLocale', `"${defaultLocale}" is not one of the locales.`);
  }
  return { locales, localeCodes: codes, defaultLocale, fallback: input.fallback ?? true };
}

function checkSlug(slug, where, slugs, problem) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    problem(where, 'slug must be lowercase letters, digits and hyphens, starting with a letter.');
    return;
  }
  if (RESERVED_SLUGS.has(slug)) problem(where, `slug "${slug}" is reserved.`);
  if (slugs.has(slug)) problem(where, `slug "${slug}" is used more than once (collections and globals share slugs).`);
  slugs.add(slug);
}

function sanitizeCollection(c, where, ctx) {
  const { problem } = ctx;
  unknownKeys(c, COLLECTION_KEYS, where, problem);
  const auth = c.auth ? sanitizeAuth(c.auth, `${where}.auth`, problem) : false;
  const upload = c.upload ? sanitizeUpload(c.upload, `${where}.upload`, ctx) : false;
  const versions = sanitizeVersions(c.versions, `${where}.versions`, problem);
  if (versions && auth) problem(`${where}.versions`, 'is not available on auth collections.');
  if (versions && upload) problem(`${where}.versions`, 'is not available on upload collections (files are not versioned).');
  checkLivePreview(c.admin?.livePreview, `${where}.admin.livePreview`, versions, problem);
  const trash = sanitizeTrash(c.trash, `${where}.trash`, problem);
  if (trash && auth) problem(`${where}.trash`, 'is not available on auth collections: deleting an account must end its access.');
  if (auth && upload) problem(where, 'a collection cannot be both an auth and an upload collection.');
  if (c.rebuild !== undefined && typeof c.rebuild !== 'boolean') problem(`${where}.rebuild`, 'must be true or false.');
  let fieldsInput = c.fields;
  if (auth && Array.isArray(c.fields)) fieldsInput = withAuthFields(c.fields, where, problem);
  const fields = sanitizeFields(fieldsInput, `${where}.fields`, ctx, { level: 'top' });
  const top = dataFields(fields);
  if (trash && top.some((f) => f.name === 'deletedAt')) {
    problem(`${where}.fields (deletedAt)`, '"deletedAt" is reserved in collections with trash: Gluon sets it.');
  }
  if (upload) {
    for (const f of top) {
      if (UPLOAD_FIELD_NAMES.has(f.name)) problem(`${where}.fields (${f.name})`, `"${f.name}" is reserved in upload collections: Gluon sets it from the file.`);
      if (upload.folders && f.name === 'folder') problem(`${where}.fields (folder)`, '"folder" is reserved in upload collections with folders.');
    }
  }
  const uploadFieldList = upload ? [...uploadFields(upload), ...(upload.folders ? [folderField(c.slug)] : [])] : [];
  const useAsTitle = c.admin?.useAsTitle ?? (top.some((f) => f.name === 'title') ? 'title' : upload ? 'filename' : 'id');
  if (useAsTitle !== 'id') {
    const f = top.find((f) => f.name === useAsTitle);
    if (useAsTitle === 'filename' && upload) {
      // the file name is a fine title for media
    } else if (!f || !TITLE_TYPES.has(f.type) || f.hasMany) {
      problem(`${where}.admin.useAsTitle`, `"${useAsTitle}" must name a top-level text-like field.`);
    }
  }

  const allFields = [...systemFields(), ...(trash ? [deletedAtField()] : []), ...uploadFieldList, ...fields];
  const search = sanitizeSearch(c.search, `${where}.search`, { fields: allFields, useAsTitle, upload, problem });

  return {
    kind: /** @type {'collection'} */ ('collection'),
    slug: c.slug,
    labels: {
      singular: c.labels?.singular ?? toLabel(c.slug.replace(/s$/, '')),
      plural: c.labels?.plural ?? toLabel(c.slug)
    },
    fields: allFields,
    access: sanitizeAccess(c.access, COLLECTION_ACCESS, `${where}.access`, problem),
    hooks: sanitizeHooks(c.hooks, COLLECTION_HOOKS, `${where}.hooks`, problem),
    admin: { ...(c.admin ?? {}), useAsTitle },
    auth,
    upload,
    versions,
    trash,
    search,
    defaultSort: c.defaultSort ?? '-createdAt',
    /** false: changes here leave a static site as it is (see rebuild/index.js). */
    rebuild: c.rebuild ?? true,
    custom: c.custom ?? {}
  };
}

function sanitizeGlobal(g, where, ctx) {
  const { problem } = ctx;
  unknownKeys(g, GLOBAL_KEYS, where, problem);
  const versions = sanitizeVersions(g.versions, `${where}.versions`, problem);
  checkLivePreview(g.admin?.livePreview, `${where}.admin.livePreview`, versions, problem);
  const fields = sanitizeFields(g.fields, `${where}.fields`, ctx, { level: 'top' });
  return {
    kind: /** @type {'global'} */ ('global'),
    slug: g.slug,
    label: g.label ?? toLabel(g.slug),
    fields: [...systemFields(), ...fields],
    access: sanitizeAccess(g.access, GLOBAL_ACCESS, `${where}.access`, problem),
    hooks: sanitizeHooks(g.hooks, GLOBAL_HOOKS, `${where}.hooks`, problem),
    admin: g.admin ?? {},
    versions,
    custom: g.custom ?? {}
  };
}

// --- rich text -------------------------------------------------------------------------------------

function sanitizeFeatures(input, where, ctx) {
  const { problem } = ctx;
  if (input === undefined) return { ...DEFAULT_FEATURES };
  if (!isPlainObject(input)) {
    problem(where, 'must be an object, e.g. { headings: [2, 3], internalLinks: ["pages"] }.');
    return { ...DEFAULT_FEATURES };
  }
  unknownKeys(input, FEATURE_KEYS, where, problem);
  /** @type {Record<string, any>} */
  const out = { ...DEFAULT_FEATURES, ...input };
  if (out.headings === false) out.headings = [];
  if (!Array.isArray(out.headings) || out.headings.some((l) => ![1, 2, 3, 4, 5, 6].includes(l))) {
    problem(`${where}.headings`, 'must be a list of heading levels from 1 to 6, or false.');
    out.headings = [];
  }
  for (const k of ['bold', 'italic', 'underline', 'strike', 'code', 'lists', 'blockquote', 'horizontalRule', 'links']) {
    if (typeof out[k] !== 'boolean') problem(`${where}.${k}`, 'must be true or false.');
  }
  for (const k of ['internalLinks', 'uploads']) {
    if (out[k] === false) out[k] = [];
    if (typeof out[k] === 'string') out[k] = [out[k]];
    if (!Array.isArray(out[k])) {
      problem(`${where}.${k}`, 'must be a list of collection slugs.');
      out[k] = [];
      continue;
    }
    for (const slug of out[k]) {
      const target = ctx.collectionInputs.get(slug);
      if (!target) problem(`${where}.${k}`, `"${slug}" is not a collection.`);
      else if (k === 'uploads' && !target.upload) problem(`${where}.${k}`, `"${slug}" is not an upload collection.`);
    }
  }
  return out;
}

// --- uploads -----------------------------------------------------------------------------------

const UPLOAD_FIELD_NAMES = new Set(['filename', 'mimeType', 'filesize', 'width', 'height', 'focalX', 'focalY', 'sizes', 'placeholder', 'url', 'file']);
const UPLOAD_KEYS = ['mimeTypes', 'maxFileSize', 'imageSizes', 'format', 'focalPoint', 'placeholder', 'storage', 'maxPixels', 'folders'];
const SIZE_KEYS = ['name', 'width', 'height', 'fit', 'format'];
const SIZE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9]*$/;

/** Site-wide upload settings: the storage adapter and limits every upload collection inherits. */
function sanitizeTopUpload(input, problem) {
  const a = input ?? {};
  if (!isPlainObject(a)) {
    problem('upload', 'must be an object.');
    return { storage: localDiskStorage(), maxFileSize: 20 * 1024 * 1024, maxPixels: 100_000_000 };
  }
  unknownKeys(a, ['storage', 'maxFileSize', 'maxPixels'], 'upload', problem);
  checkStorage(a.storage, 'upload.storage', problem);
  const maxFileSize = a.maxFileSize ?? 20 * 1024 * 1024;
  if (!Number.isInteger(maxFileSize) || maxFileSize < 1) problem('upload.maxFileSize', 'must be a whole number of bytes.');
  const maxPixels = a.maxPixels ?? 100_000_000;
  if (!Number.isInteger(maxPixels) || maxPixels < 1) problem('upload.maxPixels', 'must be a whole number.');
  return { storage: a.storage ?? localDiskStorage(), maxFileSize, maxPixels };
}

function checkStorage(storage, where, problem) {
  if (storage === undefined) return;
  const ok = storage && ['put', 'get', 'has', 'delete'].every((m) => typeof storage[m] === 'function');
  if (!ok) problem(where, 'must be a storage adapter with put, get, has and delete (see localDiskStorage).');
}

/** An upload collection's options, with defaults. */
function sanitizeUpload(input, where, ctx) {
  const { problem, topUpload } = ctx;
  const a = input === true ? {} : input;
  if (!isPlainObject(a)) {
    problem(where, 'must be true or an object.');
    return false;
  }
  unknownKeys(a, UPLOAD_KEYS, where, problem);
  checkStorage(a.storage, `${where}.storage`, problem);

  let mimeTypes = DEFAULT_MIME_TYPES;
  if (a.mimeTypes !== undefined) {
    if (!Array.isArray(a.mimeTypes) || a.mimeTypes.length === 0) problem(`${where}.mimeTypes`, 'must be a non-empty array.');
    else {
      mimeTypes = expandMimeTypes(a.mimeTypes);
      const unknown = mimeTypes.filter((m) => !FILE_TYPES_BY_MIME.has(m));
      if (unknown.length) {
        problem(`${where}.mimeTypes`, `Gluon cannot recognise ${unknown.join(', ')} from a file's content. Supported: ${[...FILE_TYPES_BY_MIME.keys()].join(', ')} (or image/*).`);
      }
    }
  }
  const maxFileSize = a.maxFileSize ?? topUpload.maxFileSize;
  if (!Number.isInteger(maxFileSize) || maxFileSize < 1) problem(`${where}.maxFileSize`, 'must be a whole number of bytes.');
  const maxPixels = a.maxPixels ?? topUpload.maxPixels;
  if (!Number.isInteger(maxPixels) || maxPixels < 1) problem(`${where}.maxPixels`, 'must be a whole number.');

  const format = a.format ?? 'webp';
  if (!SIZE_FORMAT_NAMES.includes(format)) problem(`${where}.format`, `must be one of ${SIZE_FORMAT_NAMES.join(', ')}.`);

  const imageSizes = [];
  if (a.imageSizes !== undefined && !Array.isArray(a.imageSizes)) problem(`${where}.imageSizes`, 'must be an array.');
  const names = new Set();
  for (const [i, sz] of (Array.isArray(a.imageSizes) ? a.imageSizes : []).entries()) {
    const w = `${where}.imageSizes[${i}]`;
    if (!isPlainObject(sz)) {
      problem(w, 'must be an object such as { name: "small", width: 640 }.');
      continue;
    }
    unknownKeys(sz, SIZE_KEYS, w, problem);
    if (typeof sz.name !== 'string' || !SIZE_NAME_RE.test(sz.name)) problem(w, 'name must be letters and digits, starting with a letter.');
    else if (names.has(sz.name)) problem(w, `duplicate size name "${sz.name}".`);
    names.add(sz.name);
    for (const k of ['width', 'height']) {
      if (sz[k] !== undefined && (!Number.isInteger(sz[k]) || sz[k] < 1 || sz[k] > 10000)) problem(w, `${k} must be a whole number of pixels (1–10000).`);
    }
    if (sz.width === undefined && sz.height === undefined) problem(w, 'needs a width, a height or both.');
    const fit = sz.fit ?? (sz.width && sz.height ? 'cover' : 'inside');
    if (fit !== 'cover' && fit !== 'inside') problem(w, 'fit must be "cover" (crop around the focal point) or "inside".');
    const f = sz.format ?? format;
    if (!SIZE_FORMAT_NAMES.includes(f)) problem(w, `format must be one of ${SIZE_FORMAT_NAMES.join(', ')}.`);
    imageSizes.push({ name: sz.name, width: sz.width, height: sz.height, fit, format: f });
  }
  for (const k of ['focalPoint', 'placeholder', 'folders']) {
    if (a[k] !== undefined && typeof a[k] !== 'boolean') problem(`${where}.${k}`, 'must be true or false.');
  }
  return {
    mimeTypes,
    maxFileSize,
    maxPixels,
    imageSizes,
    format,
    focalPoint: a.focalPoint ?? true,
    placeholder: a.placeholder ?? true,
    folders: a.folders === true,
    storage: a.storage ?? topUpload.storage
  };
}

/**
 * Fields Gluon adds to an upload collection. They are read and filtered like any field, but only
 * the upload pipeline writes them (`managed`), except the focal point, which editors set.
 */
function uploadFields(upload) {
  /** @returns {Record<string, any>} */
  const managed = (name, type, label, extra = {}) => ({
    name,
    type,
    label,
    localized: false,
    managed: true,
    admin: { readOnly: true, hidden: true },
    ...extra
  });
  /** @type {Record<string, any>[]} */
  const list = [
    managed('filename', 'text', 'File name', { unique: true }),
    managed('mimeType', 'text', 'File type', {}),
    managed('filesize', 'number', 'Size', { integer: true }),
    managed('width', 'number', 'Width', { integer: true }),
    managed('height', 'number', 'Height', { integer: true }),
    managed('sizes', 'json', 'Sizes')
  ];
  if (upload.focalPoint) {
    const focal = (name, label) => ({
      name,
      type: 'number',
      label,
      localized: false,
      min: 0,
      max: 100,
      defaultValue: 50,
      uploadField: true,
      admin: { hidden: true }
    });
    list.push(focal('focalX', 'Focal point (horizontal %)'), focal('focalY', 'Focal point (vertical %)'));
  }
  if (upload.placeholder) list.push(managed('placeholder', 'text', 'Placeholder'));
  return list;
}

/** `id`, `createdAt` and `updatedAt`: present on every document, never written from input. */
function systemFields() {
  return [
    { name: 'id', type: 'text', system: true, label: { en: 'ID', ar: 'المعرّف' }, localized: false, admin: { hidden: true } },
    { name: 'createdAt', type: 'date', system: true, label: { en: 'Created', ar: 'تاريخ الإنشاء' }, localized: false, admin: { readOnly: true } },
    { name: 'updatedAt', type: 'date', system: true, label: { en: 'Updated', ar: 'آخر تحديث' }, localized: false, admin: { readOnly: true } }
  ];
}

/** In collections with trash: when the document was moved there (null: it is not in the trash). */
function deletedAtField() {
  return { name: 'deletedAt', type: 'date', system: true, label: { en: 'Deleted', ar: 'تاريخ الحذف' }, localized: false, admin: { hidden: true, readOnly: true } };
}

function sanitizeAccess(access, allowed, where, problem) {
  /** @type {Record<string, Function>} */
  const out = {};
  if (access !== undefined && !isPlainObject(access)) {
    problem(where, 'must be an object of functions.');
    access = {};
  }
  unknownKeys(access ?? {}, allowed, where, problem);
  for (const key of allowed) {
    const fn = access?.[key];
    if (fn !== undefined && typeof fn !== 'function') problem(`${where}.${key}`, 'must be a function.');
    if (key === 'readVersions') continue;
    out[key] = typeof fn === 'function' ? fn : isLoggedIn;
  }
  // Seeing drafts and history: by default, whoever may update.
  out.readVersions = typeof access?.readVersions === 'function' ? access.readVersions : out.update;
  return out;
}

/**
 * `trash: true` (kept until deleted permanently) or `{ retentionDays }`.
 * @returns {false | { retentionDays: number }}
 */
function sanitizeTrash(input, where, problem) {
  if (input === undefined || input === false) return false;
  const t = input === true ? {} : input;
  if (!isPlainObject(t)) {
    problem(where, 'must be true or an object such as { retentionDays: 30 }.');
    return false;
  }
  unknownKeys(t, ['retentionDays'], where, problem);
  const retentionDays = t.retentionDays ?? 0;
  if (!Number.isInteger(retentionDays) || retentionDays < 0) {
    problem(`${where}.retentionDays`, 'must be a whole number ≥ 0 (0: keep until deleted permanently).');
  }
  return { retentionDays };
}

/**
 * `search: true` (the title and every text field) or `{ fields }`.
 * @returns {false | { title: string | null, fields: string[] }}
 */
function sanitizeSearch(input, where, { fields, useAsTitle, upload, problem }) {
  if (input === undefined || input === false) return false;
  const options = input === true ? {} : input;
  if (!isPlainObject(options)) {
    problem(where, 'must be true or an object such as { fields: ["title", "body"] }.');
    return false;
  }
  unknownKeys(options, ['fields'], where, problem);
  const top = dataFields(fields);

  const titleField = top.find((f) => f.name === useAsTitle);
  const title = titleField && !titleField.system && isSearchable(titleField) && ['text', 'textarea', 'email', 'select'].includes(titleField.type) && !titleField.hasMany ? useAsTitle : null;

  if (options.fields === undefined) {
    // The file name is the only text Gluon keeps for an upload that a person would search for. A
    // slug repeats the title, and would start every excerpt.
    const list = top
      .filter((f) => f.name !== title && !f.admin?.slugFrom && !f.system && (!f.managed || (upload && f.name === 'filename')) && holdsText(f))
      .map((f) => f.name);
    if (!title && !list.length) problem(where, 'there is no text to search in this collection.');
    return { title, fields: list };
  }

  if (!Array.isArray(options.fields) || !options.fields.length || options.fields.some((p) => typeof p !== 'string')) {
    problem(`${where}.fields`, 'must be a non-empty list of field names.');
    return { title, fields: [] };
  }
  /** @type {Map<string, any>} */
  const found = new Map();
  for (const path of options.fields) {
    let list = top;
    let field = null;
    for (const name of path.split('.')) {
      if (field) list = field.type === 'group' ? dataFields(field.fields) : [];
      field = list.find((f) => f.name === name) ?? null;
      if (!field || !isSearchable(field)) break;
    }
    if (!field) problem(`${where}.fields`, `"${path}" is not a field (a dotted path reaches into groups only).`);
    else if (!isSearchable(field)) problem(`${where}.fields`, `"${path}" is hidden or has access.read: it cannot be searched, or its value could be guessed.`);
    else if (field.system || !(['email', 'select'].includes(field.type) || holdsText(field))) problem(`${where}.fields`, `"${path}" has no text to search.`);
    else found.set(path, field);
  }
  // A path inside a listed group is already indexed with it (`email` and `select` are not).
  const covered = ([path, field]) => !['email', 'select'].includes(field.type) && [...found.keys()].some((other) => path.startsWith(`${other}.`));
  return { title, fields: [...found].filter((entry) => !covered(entry)).map(([path]) => path) };
}

/**
 * `versions: true` (history) or `{ drafts: true | { autosave, schedule }, maxPerDoc }`.
 * @returns {false | { drafts: false | { autosave: false | { interval: number }, schedule: boolean }, maxPerDoc: number }}
 */
function sanitizeVersions(input, where, problem) {
  if (input === undefined || input === false) return false;
  const v = input === true ? {} : input;
  if (!isPlainObject(v)) {
    problem(where, 'must be true or an object such as { drafts: true }.');
    return false;
  }
  unknownKeys(v, ['drafts', 'maxPerDoc'], where, problem);
  const maxPerDoc = v.maxPerDoc ?? 100;
  if (!Number.isInteger(maxPerDoc) || maxPerDoc < 1) problem(`${where}.maxPerDoc`, 'must be a whole number ≥ 1.');
  /** @type {false | { autosave: false | { interval: number }, schedule: boolean }} */
  let drafts = false;
  if (v.drafts === true) drafts = { autosave: false, schedule: false };
  else if (isPlainObject(v.drafts)) {
    unknownKeys(v.drafts, ['autosave', 'schedule'], `${where}.drafts`, problem);
    const schedule = v.drafts.schedule ?? false;
    if (typeof schedule !== 'boolean') problem(`${where}.drafts.schedule`, 'must be true or false.');
    const a = v.drafts.autosave;
    let autosave = /** @type {false | { interval: number }} */ (false);
    if (a === true) autosave = { interval: 800 };
    else if (isPlainObject(a)) {
      unknownKeys(a, ['interval'], `${where}.drafts.autosave`, problem);
      const interval = a.interval ?? 800;
      if (!Number.isInteger(interval) || interval < 200) problem(`${where}.drafts.autosave.interval`, 'must be a whole number of milliseconds ≥ 200.');
      autosave = { interval };
    } else if (a !== undefined && a !== false) problem(`${where}.drafts.autosave`, 'must be true, false or { interval }.');
    drafts = { autosave, schedule: schedule === true };
  } else if (v.drafts !== undefined && v.drafts !== false) problem(`${where}.drafts`, 'must be true, false or { autosave }.');
  return { drafts, maxPerDoc };
}

/**
 * The top-level `scheduler`: how often this process carries out planned publishes. True or
 * unset: every 30 seconds; false: never (another process or `gluon schedule:run` does it).
 * @returns {false | { interval: number }}
 */
function sanitizeScheduler(input, problem) {
  const interval = 30_000;
  if (input === undefined || input === true) return { interval };
  if (input === false) return false;
  if (!isPlainObject(input)) {
    problem('scheduler', 'must be true, false or { interval }.');
    return { interval };
  }
  unknownKeys(input, ['interval'], 'scheduler', problem);
  const ms = input.interval ?? interval;
  // Above 2^31 - 1 a timer would fire at once.
  if (!Number.isInteger(ms) || ms < 1000 || ms > 2_147_483_647) problem('scheduler.interval', 'must be a whole number of milliseconds ≥ 1000.');
  return { interval: ms };
}

/** `admin.livePreview: { url: ({ data, locale }) => string, breakpoints? }` */
function checkLivePreview(lp, where, versions, problem) {
  if (lp === undefined) return;
  if (!isPlainObject(lp) || typeof lp.url !== 'function') {
    problem(where, 'must be an object with a url function: { url: ({ data, locale }) => `/posts/${data.slug}` }.');
    return;
  }
  unknownKeys(lp, ['url', 'breakpoints'], where, problem);
  if (!versions || !versions.drafts) problem(where, 'needs drafts: set versions: { drafts: true } (the preview shows the unpublished draft).');
  if (lp.breakpoints !== undefined) {
    const ok =
      Array.isArray(lp.breakpoints) &&
      lp.breakpoints.every((b) => isPlainObject(b) && typeof b.label === 'string' && Number.isInteger(b.width) && b.width > 0);
    if (!ok) problem(`${where}.breakpoints`, 'must be a list of { label, width, height? }.');
  }
}

function sanitizeHooks(hooks, allowed, where, problem) {
  /** @type {Record<string, Function[]>} */
  const out = {};
  if (hooks !== undefined && !isPlainObject(hooks)) {
    problem(where, 'must be an object of arrays of functions.');
    hooks = {};
  }
  unknownKeys(hooks ?? {}, allowed, where, problem);
  for (const key of allowed) {
    const list = hooks?.[key] === undefined ? [] : [hooks[key]].flat();
    if (list.some((fn) => typeof fn !== 'function')) problem(`${where}.${key}`, 'must contain only functions.');
    out[key] = list.filter((fn) => typeof fn === 'function');
  }
  return out;
}

/**
 * @param {any} fields
 * @param {string} where
 * @param {any} ctx
 * @param {{ level: 'top' | 'group' | 'row', localizedParent?: boolean }} scope
 *   level 'row' = inside an array row or block (JSON storage): no localized, no unique.
 */
function sanitizeFields(fields, where, ctx, scope) {
  const { problem } = ctx;
  if (!Array.isArray(fields) || fields.length === 0) {
    problem(where, 'must be a non-empty array of fields.');
    return [];
  }
  const out = fields.map((f, i) => sanitizeField(f, `${where}[${i}]${f?.name ? ` (${f.name})` : ''}`, ctx, scope));

  // Names must be unique among the data fields of one level (layout fields are transparent).
  const seen = new Set();
  for (const f of dataFields(out)) {
    if (seen.has(f.name)) problem(where, `field name "${f.name}" is used more than once at this level.`);
    seen.add(f.name);
  }
  // Declarative conditions may only refer to sibling data fields.
  const siblings = new Set(dataFields(out).map((f) => f.name));
  walkLayout(out, (f) => {
    if (f.admin?.condition !== undefined) checkCondition(f.admin.condition, siblings, `${where} (${f.name ?? f.type}).admin.condition`, problem);
  });
  return out;
}

function walkLayout(fields, fn) {
  for (const f of fields) {
    fn(f);
    if (f.type === 'tabs') for (const t of f.tabs ?? []) walkLayout(t.fields ?? [], fn);
    else if (isLayoutField(f)) walkLayout(f.fields ?? [], fn);
  }
}

function checkCondition(cond, siblings, where, problem) {
  if (!isPlainObject(cond)) return problem(where, 'must be an object such as { field: "type", equals: "video" }.');
  if (cond.and || cond.or) {
    const list = cond.and ?? cond.or;
    if (!Array.isArray(list)) return problem(where, 'and/or must be arrays.');
    list.forEach((c, i) => checkCondition(c, siblings, `${where}.${cond.and ? 'and' : 'or'}[${i}]`, problem));
    return;
  }
  if (!siblings.has(cond.field)) problem(where, `refers to "${cond.field}", which is not a sibling field.`);
  const ops = ['equals', 'notEquals', 'in', 'exists'].filter((k) => k in cond);
  if (ops.length !== 1) problem(where, 'needs exactly one of equals, notEquals, in, exists.');
}

function sanitizeField(f, where, ctx, scope) {
  const { problem } = ctx;
  if (!isPlainObject(f)) {
    problem(where, 'must be an object.');
    return { type: 'row', fields: [] };
  }
  if (!FIELD_TYPES.includes(f.type)) {
    problem(where, `unknown field type "${f.type}". Known types: ${FIELD_TYPES.join(', ')}.`);
    return { type: 'row', fields: [] };
  }
  unknownKeys(f, FIELD_KEYS[f.type], where, problem);
  // Accepted names so the config format is stable, but not built yet: refuse rather than ignore.

  if (isLayoutField(f)) {
    if (f.type === 'tabs') {
      if (!Array.isArray(f.tabs) || f.tabs.length === 0) {
        problem(where, 'tabs needs a non-empty tabs array.');
        return { ...f, tabs: [] };
      }
      return {
        ...f,
        tabs: f.tabs.map((t, i) => ({
          ...t,
          label: t.label ?? `Tab ${i + 1}`,
          fields: sanitizeFields(t.fields, `${where}.tabs[${i}].fields`, ctx, scope)
        }))
      };
    }
    return { ...f, fields: sanitizeFields(f.fields, `${where}.fields`, ctx, scope) };
  }

  if (typeof f.name !== 'string' || !FIELD_NAME_RE.test(f.name)) {
    problem(where, 'name must start with a letter and contain only letters, digits and underscores.');
  } else if (scope.level === 'top' && RESERVED_TOP_FIELDS.has(f.name)) {
    problem(where, `"${f.name}" is reserved.`);
  } else if (scope.level === 'row' && RESERVED_ROW_FIELDS.has(f.name)) {
    problem(where, `"${f.name}" is reserved inside arrays and blocks.`);
  }

  /** @type {Record<string, any>} */
  const field = { ...f, label: f.label ?? toLabel(f.name ?? f.type), admin: f.admin ?? {} };

  // Localization: only top-level fields and groups (stored in columns) may be localized in v1.
  if (field.localized && scope.level === 'row') {
    problem(where, 'fields inside arrays and blocks cannot be localized; localize the whole array or blocks field instead.');
  }
  field.localized = ctx.localized && Boolean(field.localized || scope.localizedParent);

  for (const key of ['required', 'unique', 'index', 'hidden', 'hasMany', 'integer', 'localized']) {
    if (f[key] !== undefined && typeof f[key] !== 'boolean') problem(where, `${key} must be true or false.`);
  }
  if (field.validate !== undefined && typeof field.validate !== 'function') problem(where, 'validate must be a function.');
  if (field.access !== undefined) {
    if (!isPlainObject(field.access)) problem(where, 'access must be an object of functions.');
    else {
      unknownKeys(field.access, FIELD_ACCESS, `${where}.access`, problem);
      for (const [k, fn] of Object.entries(field.access)) {
        if (typeof fn !== 'function') problem(`${where}.access.${k}`, 'must be a function.');
      }
    }
  }
  if (field.unique) {
    const storedInColumn =
      ['text', 'textarea', 'email', 'number', 'date', 'select'].includes(field.type) && !field.hasMany;
    if (scope.level === 'row') problem(where, 'unique is not supported inside arrays and blocks.');
    else if (!storedInColumn) problem(where, `unique is not supported on ${field.hasMany ? 'hasMany ' : ''}${field.type} fields.`);
  }
  if (field.index && scope.level === 'row') problem(where, 'index is not supported inside arrays and blocks.');

  for (const key of ['min', 'max', 'minLength', 'maxLength', 'minRows', 'maxRows']) {
    if (field[key] !== undefined && (typeof field[key] !== 'number' || Number.isNaN(field[key]))) {
      problem(where, `${key} must be a number.`);
    }
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) problem(where, 'min is greater than max.');
  if (field.minLength !== undefined && field.maxLength !== undefined && field.minLength > field.maxLength) {
    problem(where, 'minLength is greater than maxLength.');
  }
  if (field.minRows !== undefined && field.maxRows !== undefined && field.minRows > field.maxRows) {
    problem(where, 'minRows is greater than maxRows.');
  }

  switch (field.type) {
    case 'select': {
      if (!Array.isArray(f.options) || f.options.length === 0) {
        problem(where, 'select needs a non-empty options array.');
        field.options = [];
        break;
      }
      field.options = f.options.map((o) =>
        typeof o === 'string' ? { value: o, label: o } : { ...o, label: o.label ?? o.value }
      );
      const values = field.options.map((o) => o.value);
      if (values.some((v) => typeof v !== 'string' || v === '')) problem(where, 'option values must be non-empty strings.');
      if (new Set(values).size !== values.length) problem(where, 'option values must be unique.');
      if (field.defaultValue !== undefined && typeof field.defaultValue !== 'function') {
        const defaults = field.hasMany ? [field.defaultValue].flat() : [field.defaultValue];
        if (defaults.some((d) => !values.includes(d))) problem(where, 'defaultValue is not one of the options.');
      }
      break;
    }
    case 'relationship':
    case 'upload': {
      const targets = [f.relationTo].flat();
      field.polymorphic = Array.isArray(f.relationTo);
      if (!targets.length || targets.some((t) => typeof t !== 'string')) {
        problem(where, 'relationTo must be a collection slug or an array of slugs.');
        field.relationTo = field.polymorphic ? [] : '';
        break;
      }
      for (const t of targets) {
        const target = ctx.collectionInputs.get(t);
        if (!target) problem(where, `relationTo "${t}" is not a collection.`);
        else if (field.type === 'upload' && !target.upload) problem(where, `relationTo "${t}" is not an upload collection.`);
      }
      field.hasMany = Boolean(f.hasMany);
      if (f.filterOptions !== undefined && typeof f.filterOptions !== 'function' && !isPlainObject(f.filterOptions)) {
        problem(where, 'filterOptions must be a where object or a function returning one (or true).');
      }
      break;
    }
    case 'richText':
      field.features = sanitizeFeatures(f.features, `${where}.features`, ctx);
      break;
    case 'group':
      field.fields = sanitizeFields(f.fields, `${where}.fields`, ctx, {
        level: scope.level === 'row' ? 'row' : 'group',
        localizedParent: scope.level === 'row' ? false : field.localized
      });
      break;
    case 'array':
      field.fields = sanitizeFields(f.fields, `${where}.fields`, ctx, { level: 'row' });
      field.labels = { singular: f.labels?.singular ?? 'Row', plural: f.labels?.plural ?? 'Rows' };
      break;
    case 'blocks': {
      if (!Array.isArray(f.blocks) || f.blocks.length === 0) {
        problem(where, 'blocks needs a non-empty blocks array.');
        field.blocks = [];
        break;
      }
      const seen = new Set();
      field.blocks = f.blocks.map((b, i) => {
        const bw = `${where}.blocks[${i}]${b?.slug ? ` (${b.slug})` : ''}`;
        if (!isPlainObject(b) || typeof b.slug !== 'string' || !BLOCK_SLUG_RE.test(b.slug)) {
          problem(bw, 'each block needs a slug of letters, digits, - or _.');
          return { slug: '', labels: {}, fields: [] };
        }
        unknownKeys(b, ['slug', 'labels', 'fields', 'admin', 'interfaceName', 'custom'], bw, problem);
        if (seen.has(b.slug)) problem(bw, `block slug "${b.slug}" is used more than once.`);
        seen.add(b.slug);
        return {
          ...b,
          labels: { singular: b.labels?.singular ?? toLabel(b.slug), plural: b.labels?.plural ?? toLabel(b.slug) },
          fields: sanitizeFields(b.fields, `${bw}.fields`, ctx, { level: 'row' })
        };
      });
      field.blocksBySlug = new Map(field.blocks.map((b) => [b.slug, b]));
      break;
    }
  }
  return field;
}

function unknownKeys(obj, allowed, where, problem) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) problem(where, `unknown option "${key}".`);
  }
}

// --- auth --------------------------------------------------------------------------------------

const AUTH_KEYS = ['tokenExpiration', 'maxAge', 'maxLoginAttempts', 'lockTime', 'password', 'apiKeys', 'forgotPassword', 'mfa'];
const MIN_HASH_COST = 2 ** 14;

/**
 * `auth: true` or an options object. Times are in seconds.
 * @param {any} input
 * @param {string} where
 * @param {(where: string, msg: string) => void} problem
 */
function sanitizeAuth(input, where, problem) {
  const a = input === true ? {} : input;
  if (!isPlainObject(a)) {
    problem(where, 'must be true or an object.');
    return false;
  }
  unknownKeys(a, AUTH_KEYS, where, problem);
  const seconds = (key, fallback, min = 1) => {
    const v = a[key] ?? fallback;
    if (!Number.isInteger(v) || v < min) problem(`${where}.${key}`, `must be a whole number of seconds ≥ ${min}.`);
    return v;
  };
  const tokenExpiration = seconds('tokenExpiration', 7 * 24 * 3600, 60);
  const maxAge = seconds('maxAge', 30 * 24 * 3600, 60);
  if (maxAge < tokenExpiration) problem(`${where}.maxAge`, 'must be at least tokenExpiration.');
  const maxLoginAttempts = a.maxLoginAttempts ?? 5;
  if (!Number.isInteger(maxLoginAttempts) || maxLoginAttempts < 0) {
    problem(`${where}.maxLoginAttempts`, 'must be a whole number ≥ 0 (0 turns lockout off).');
  }
  const lockTime = seconds('lockTime', 600);

  const pw = a.password ?? {};
  if (!isPlainObject(pw)) problem(`${where}.password`, 'must be an object.');
  unknownKeys(pw, ['minLength', 'maxLength', 'hashCost'], `${where}.password`, problem);
  const minLength = pw.minLength ?? 12;
  const maxLength = pw.maxLength ?? 256;
  if (!Number.isInteger(minLength) || minLength < 8) problem(`${where}.password.minLength`, 'must be a whole number ≥ 8.');
  if (!Number.isInteger(maxLength) || maxLength < minLength || maxLength > 1024) {
    problem(`${where}.password.maxLength`, 'must be between minLength and 1024.');
  }
  const hashCost = pw.hashCost ?? 2 ** 17;
  if (!Number.isInteger(hashCost) || hashCost < MIN_HASH_COST || (hashCost & (hashCost - 1)) !== 0) {
    problem(`${where}.password.hashCost`, `must be a power of two ≥ ${MIN_HASH_COST}.`);
  }

  const fp = a.forgotPassword ?? {};
  if (!isPlainObject(fp)) problem(`${where}.forgotPassword`, 'must be an object.');
  unknownKeys(fp, ['expiration', 'generateEmail'], `${where}.forgotPassword`, problem);
  const resetExpiration = fp.expiration ?? 3600;
  if (!Number.isInteger(resetExpiration) || resetExpiration < 60) {
    problem(`${where}.forgotPassword.expiration`, 'must be a whole number of seconds ≥ 60.');
  }
  if (fp.generateEmail !== undefined && typeof fp.generateEmail !== 'function') {
    problem(`${where}.forgotPassword.generateEmail`, 'must be a function.');
  }

  return {
    tokenExpiration,
    maxAge,
    maxLoginAttempts,
    lockTime,
    password: { minLength, maxLength, hashCost },
    apiKeys: a.apiKeys ?? true,
    forgotPassword: { expiration: resetExpiration, generateEmail: fp.generateEmail ?? null },
    mfa: sanitizeMfa(a.mfa, `${where}.mfa`, problem)
  };
}

/** The default "is this user an admin?" test for `mfa.required: 'admins'`. */
const hasAdminRole = ({ user }) => {
  const roles = user?.roles;
  return Array.isArray(roles) ? roles.includes('admin') : roles === 'admin';
};

/**
 * Two-factor authentication (TOTP). On by default (users may turn it on for themselves);
 * `false` turns it off for the collection. `required` makes it compulsory.
 * @param {any} input
 * @param {string} where
 * @param {(where: string, msg: string) => void} problem
 */
function sanitizeMfa(input, where, problem) {
  if (input === false) return false;
  const m = input === undefined || input === true ? {} : input;
  if (!isPlainObject(m)) {
    problem(where, 'must be false or an object.');
    return false;
  }
  unknownKeys(m, ['required', 'isAdmin', 'issuer', 'challengeExpiration'], where, problem);
  const required = m.required ?? false;
  if (![false, 'admins', 'all'].includes(required)) problem(`${where}.required`, "must be 'admins', 'all' or false.");
  if (m.isAdmin !== undefined && typeof m.isAdmin !== 'function') problem(`${where}.isAdmin`, 'must be a function ({ user }) => boolean.');
  if (m.issuer !== undefined && (typeof m.issuer !== 'string' || !m.issuer.trim() || m.issuer.includes(':'))) {
    problem(`${where}.issuer`, 'must be a non-empty string without ":".');
  }
  const challengeExpiration = m.challengeExpiration ?? 300;
  if (!Number.isInteger(challengeExpiration) || challengeExpiration < 60 || challengeExpiration > 3600) {
    problem(`${where}.challengeExpiration`, 'must be a whole number of seconds between 60 and 3600.');
  }
  return { required, isAdmin: m.isAdmin ?? hasAdminRole, issuer: m.issuer ?? null, challengeExpiration };
}

/** Auth collections always have a required, unique `email`; `password` is reserved for input. */
function withAuthFields(fields, where, problem) {
  const top = dataFields(fields.filter((f) => isPlainObject(f)));
  if (top.some((f) => f.name === 'password')) {
    problem(where, '"password" is reserved in auth collections: Gluon handles it (write-only, stored hashed).');
  }
  const existing = top.find((f) => f.name === 'email');
  if (!existing) {
    return [{ name: 'email', type: 'email', required: true, unique: true, label: { en: 'Email', ar: 'البريد الإلكتروني' } }, ...fields];
  }
  if (existing.type !== 'email') problem(`${where}.fields (email)`, 'in an auth collection "email" must be an email field.');
  if (existing.localized) problem(`${where}.fields (email)`, 'in an auth collection "email" cannot be localized.');
  return fields.map((f) => (f === existing ? { ...f, required: true, unique: true } : f));
}

function sanitizeEmail(input, problem) {
  if (input === undefined || input === null) return null;
  if (!isPlainObject(input)) {
    problem('email', 'must be an object with a send function.');
    return null;
  }
  unknownKeys(input, ['send', 'from'], 'email', problem);
  if (typeof input.send !== 'function') problem('email.send', 'must be a function ({ to, from, subject, text, html }) => Promise.');
  if (input.from !== undefined && typeof input.from !== 'string') problem('email.from', 'must be a string.');
  return { send: input.send, from: input.from ?? null };
}

function sanitizeCors(input, problem) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    problem('cors', 'must be an array of origins, e.g. ["https://app.example.com"].');
    return [];
  }
  return input.filter((o, i) => {
    let ok = false;
    try {
      ok = typeof o === 'string' && new URL(o).origin === o;
    } catch {}
    if (!ok) problem(`cors[${i}]`, `"${o}" must be an origin like https://app.example.com (no path, no "*").`);
    return ok;
  });
}

/**
 * `typescript`: where `gluon generate:types` writes, and in which form.
 * @param {any} input @param {(where: string, message: string) => void} problem
 */
function sanitizeTypescript(input, problem) {
  if (input === undefined) return { outputFile: 'src/lib/cms-types.d.ts', format: 'dts' };
  if (!isPlainObject(input)) {
    problem('typescript', 'must be an object such as { outputFile: "src/lib/cms-types.d.ts" }.');
    return { outputFile: 'src/lib/cms-types.d.ts', format: 'dts' };
  }
  unknownKeys(input, ['outputFile', 'format'], 'typescript', problem);
  const format = input.format ?? 'dts';
  if (format !== 'dts' && format !== 'jsdoc') problem('typescript.format', 'must be "dts" or "jsdoc".');
  const outputFile = input.outputFile ?? (format === 'jsdoc' ? 'src/lib/cms-types.js' : 'src/lib/cms-types.d.ts');
  if (typeof outputFile !== 'string' || !outputFile) problem('typescript.outputFile', 'must be a file path.');
  return { outputFile, format };
}
