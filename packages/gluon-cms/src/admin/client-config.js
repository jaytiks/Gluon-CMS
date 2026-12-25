import { dataFields } from '../fields/index.js';

/**
 * The part of the config the admin panel needs in the browser: slugs, labels, field shapes,
 * options, declarative conditions and admin settings. Functions (access, hooks, validate,
 * function defaults), the database, email, the secret and storage never leave the server.
 * Computed once per CMS.
 */

/** Field options copied to the browser when set. */
const FIELD_PROPS = [
  'name',
  'type',
  'label',
  'required',
  'unique',
  'localized',
  'hasMany',
  'min',
  'max',
  'integer',
  'minLength',
  'maxLength',
  'minRows',
  'maxRows',
  'relationTo',
  'polymorphic',
  'folderField',
  'labels',
  'system'
];

/** `admin` options copied to the browser. */
const FIELD_ADMIN_PROPS = [
  'description',
  'placeholder',
  'position',
  'readOnly',
  'hidden',
  'width',
  'condition',
  'step',
  'rows',
  'date',
  'slugFrom',
  'initCollapsed'
];

/** @type {WeakMap<object, any>} */
const cache = new WeakMap();

/** @param {any} config  sanitized config */
export function getClientConfig(config) {
  let out = cache.get(config);
  if (!out) {
    out = buildClientConfig(config);
    cache.set(config, out);
  }
  return out;
}

/** @param {any} config */
function buildClientConfig(config) {
  return {
    routes: { ...config.routes },
    serverURL: config.serverURL ?? null,
    admin: {
      user: config.admin.user ?? null,
      meta: jsonSafe(config.admin.meta ?? {})
    },
    localization: config.localization
      ? {
          locales: config.localization.locales.map((/** @type {any} */ l) => ({ code: l.code, label: l.label, dir: l.dir })),
          defaultLocale: config.localization.defaultLocale
        }
      : null,
    collections: config.collections.map((/** @type {any} */ c) => clientCollection(c)),
    globals: config.globals.map((/** @type {any} */ g) => ({
      slug: g.slug,
      label: jsonSafe(g.label),
      admin: {
        group: jsonSafe(g.admin.group ?? null),
        description: jsonSafe(g.admin.description ?? null),
        hidden: Boolean(g.admin.hidden)
      },
      versions: clientVersions(g),
      fields: clientFields(g.fields)
    }))
  };
}

/** @param {any} c */
function clientCollection(c) {
  const top = dataFields(c.fields).filter((f) => !f.hidden && !f.admin?.hidden && f.name !== 'id');
  const useAsTitle = c.admin.useAsTitle;
  const defaultColumns =
    c.admin.defaultColumns ??
    [
      useAsTitle,
      ...top
        .filter((f) => !f.system && f.name !== useAsTitle && ['text', 'email', 'number', 'select', 'checkbox', 'date'].includes(f.type))
        .slice(0, 3)
        .map((f) => f.name),
      'updatedAt'
    ];
  return {
    slug: c.slug,
    labels: jsonSafe(c.labels),
    auth: c.auth
      ? {
          apiKeys: Boolean(c.auth.apiKeys),
          mfa: c.auth.mfa ? { required: c.auth.mfa.required } : false,
          password: { minLength: c.auth.password.minLength, maxLength: c.auth.password.maxLength }
        }
      : null,
    upload: c.upload
      ? {
          mimeTypes: c.upload.mimeTypes,
          maxFileSize: c.upload.maxFileSize,
          focalPoint: c.upload.focalPoint,
          folders: c.upload.folders,
          imageSizes: c.upload.imageSizes.map((/** @type {any} */ s) => s.name)
        }
      : null,
    trash: c.trash ? { retentionDays: c.trash.retentionDays } : null,
    // The upload collection this one holds the folders of.
    folderOf: c.folderOf ?? null,
    // Only whether it is searched: which fields are is the server's business.
    search: Boolean(c.search),
    defaultSort: c.defaultSort,
    versions: clientVersions(c),
    admin: {
      useAsTitle,
      defaultColumns,
      listSearchableFields: c.admin.listSearchableFields ?? (useAsTitle === 'id' ? [] : [useAsTitle]),
      group: jsonSafe(c.admin.group ?? null),
      description: jsonSafe(c.admin.description ?? null),
      hidden: Boolean(c.admin.hidden),
      pagination: {
        defaultLimit: c.admin.pagination?.defaultLimit ?? 25,
        limits: c.admin.pagination?.limits ?? [10, 25, 50, 100]
      }
    },
    fields: clientFields(c.fields)
  };
}

/**
 * What the panel needs about versions: whether drafts exist, whether autosave is on, and
 * whether the entity has a live preview (its url function stays on the server).
 * @param {any} entity  collection or global config
 * @returns {null | { drafts: boolean | { schedule: true }, autosave: number | null, livePreview: boolean }}
 */
function clientVersions(entity) {
  if (!entity.versions) return null;
  const drafts = entity.versions.drafts;
  return {
    // `versions.drafts.schedule` is true where publishing can be planned ahead.
    drafts: drafts && drafts.schedule ? { schedule: true } : Boolean(drafts),
    autosave: drafts && drafts.autosave ? drafts.autosave.interval : null,
    livePreview: Boolean(entity.admin?.livePreview)
  };
}

/**
 * @param {any[]} fields
 * @returns {any[]}
 */
export function clientFields(fields) {
  const out = [];
  for (const f of fields) {
    if (f.hidden) continue; // never sent from the API, so never shown
    /** @type {Record<string, any>} */
    const cf = {};
    for (const key of FIELD_PROPS) if (f[key] !== undefined) cf[key] = jsonSafe(f[key]);
    cf.admin = {};
    for (const key of FIELD_ADMIN_PROPS) if (f.admin?.[key] !== undefined) cf.admin[key] = jsonSafe(f.admin[key]);
    // Static defaults let the form fill new array rows; function defaults run on the server.
    if (f.defaultValue !== undefined && typeof f.defaultValue !== 'function') cf.defaultValue = jsonSafe(f.defaultValue);
    if (f.options) cf.options = f.options.map((/** @type {any} */ o) => ({ value: o.value, label: jsonSafe(o.label) }));
    if (f.fields) cf.fields = clientFields(f.fields);
    if (f.tabs) {
      cf.tabs = f.tabs.map((/** @type {any} */ t) => ({
        label: jsonSafe(t.label),
        description: jsonSafe(t.description ?? null),
        fields: clientFields(t.fields)
      }));
    }
    if (f.blocks) {
      cf.blocks = f.blocks.map((/** @type {any} */ b) => ({
        slug: b.slug,
        labels: jsonSafe(b.labels),
        description: jsonSafe(b.admin?.description ?? null),
        fields: clientFields(b.fields)
      }));
    }
    if (f.access) cf.hasAccess = true;
    if (f.type === 'richText') cf.features = jsonSafe(f.features);
    if (f.filterOptions !== undefined) cf.hasFilterOptions = true;
    out.push(cf);
  }
  return out;
}

/**
 * Drop functions and other values that cannot be serialized.
 * @param {unknown} value
 * @returns {any}
 */
function jsonSafe(value) {
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') return undefined;
  if (Array.isArray(value)) return value.map(jsonSafe).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const safe = jsonSafe(v);
      if (safe !== undefined) out[k] = safe;
    }
    return out;
  }
  return value;
}
