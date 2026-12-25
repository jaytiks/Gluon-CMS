import { dataFields, isRelationshipField } from '../fields/index.js';
import { toSnakeCase } from '../utils/index.js';
import { richTextRefs } from '../richtext/schema.js';

/** Rels rows for references inside rich text use the field's path plus this suffix. */
export const RICH_TEXT_SUFFIX = '#richText';

/**
 * The table model: an adapter-neutral description of every table, built from the sanitized
 * config. Database adapters turn it into real Drizzle tables. See docs/architecture.md §4.
 *
 * Column types: 'id' (text primary key), 'serial', 'text', 'integer', 'real', 'boolean',
 * 'timestamp', 'json'.
 *
 * @typedef {{ name: string, type: string, primaryKey?: boolean, notNull?: boolean,
 *   references?: { table: string, column: string, onDelete: 'cascade' | 'set null' } }} ColumnDef
 * @typedef {{ name: string, columns: string[], unique: boolean }} IndexDef
 * @typedef {{ name: string, columns: ColumnDef[], indexes: IndexDef[] }} TableDef
 *
 * A storage location for a field path:
 * @typedef {{ kind: 'column', table: 'main' | 'locales', column: string, field: any, localized: boolean, path: string }
 *   | { kind: 'rels', field: any, localized: boolean, path: string }} Location
 *
 * @typedef {Object} EntityStorage
 * @property {'collection' | 'global'} kind
 * @property {string} slug
 * @property {any} config            sanitized collection or global config
 * @property {string} main           main table name
 * @property {string | null} locales locales table name
 * @property {string | null} rels    rels table name
 * @property {Map<string, Location>} locations  field path ('seo.title') → storage location
 * @property {Map<string, string>} relColumns   target collection slug → rels column name
 * @property {(doc: any) => RelRow[]} extractRels
 * @property {EntityStorage | null} [published]  drafts: the published copy's tables (see below)
 * @property {null | 'main' | 'locales'} [publication]  set on a published copy: where `_published_at`
 *   lives (one per document, or one per locale row: a locale row exists only once published)
 * @property {string | null} [versions]  version history table
 * @property {EntityStorage} [draft]  on a published copy: the entity it copies
 *
 * Drafts (docs/architecture.md §14): an entity with `versions.drafts` keeps its normal tables
 * for the latest saved state of every document, drafts included, and a second set of tables
 * with the same columns (`<table>_published`, `_published_locales`, `_published_rels`) holding
 * only what has been published, per locale. Reads for the public use the published copy, so a
 * draft can never leak through a careless access function.
 *
 * @typedef {{ path: string, locale: string | null, order: number, relationTo: string, value: string }} RelRow
 */

/**
 * @param {import('../config/sanitize.js').SanitizedConfig} config
 */
export function buildTableModel(config) {
  /** @type {Map<string, TableDef>} */
  const tables = new Map();
  /** @type {Map<string, EntityStorage>} */
  const collections = new Map();
  /** @type {Map<string, EntityStorage>} */
  const globals = new Map();
  const tableOf = (slug) => toSnakeCase(slug);
  const localeCodes = config.localization?.localeCodes ?? [];

  const addTable = (/** @type {TableDef} */ table) => {
    if (tables.has(table.name)) {
      throw new Error(`Gluon: two parts of the config both need a table named "${table.name}". Rename one of the collections or globals.`);
    }
    tables.set(table.name, table);
  };

  for (const entity of [...config.collections, ...config.globals]) {
    const main = tableOf(entity.slug);
    /** @type {ColumnDef[]} */
    const mainCols = [
      { name: 'id', type: 'id', primaryKey: true },
      { name: 'created_at', type: 'timestamp', notNull: true },
      { name: 'updated_at', type: 'timestamp', notNull: true }
    ];
    // The trash (see `setTrashed` in the adapter). The published copy mirrors the column and
    // never writes it: only the main row says whether a document is in the trash.
    const trash = entity.kind === 'collection' && Boolean(entity.trash);
    if (trash) mainCols.push({ name: 'deleted_at', type: 'timestamp' });
    /** @type {ColumnDef[]} */
    const localeCols = [];
    /** @type {IndexDef[]} */
    const mainIndexes = [{ name: `${main}_created_at_idx`, columns: ['created_at'], unique: false }];
    if (trash) mainIndexes.push({ name: `${main}_deleted_at_idx`, columns: ['deleted_at'], unique: false });
    /** @type {IndexDef[]} */
    const localeIndexes = [];
    /** @type {Map<string, Location>} */
    const locations = new Map();
    const relTargets = new Set();
    const localesName = `${main}_locales`;

    for (const f of entity.fields.filter((f) => f.system)) {
      const column = f.name === 'id' ? 'id' : toSnakeCase(f.name);
      locations.set(f.name, { kind: 'column', table: 'main', column, field: f, localized: false, path: f.name });
    }

    const walk = (fields, pathPrefix, colPrefix) => {
      for (const field of dataFields(fields)) {
        if (field.system) continue;
        const path = pathPrefix ? `${pathPrefix}.${field.name}` : field.name;
        const col = colPrefix ? `${colPrefix}_${toSnakeCase(field.name)}` : toSnakeCase(field.name);
        const localized = Boolean(field.localized);
        const tableKey = localized ? 'locales' : 'main';
        const cols = localized ? localeCols : mainCols;
        const indexes = localized ? localeIndexes : mainIndexes;
        const tableName = localized ? localesName : main;

        if (field.type === 'group') {
          walk(field.fields, path, col);
          continue;
        }
        if (isRelationshipField(field)) {
          if (!field.hasMany && !field.polymorphic) {
            const column = `${col}_id`;
            cols.push({
              name: column,
              type: 'text',
              references: { table: tableOf(field.relationTo), column: 'id', onDelete: 'set null' }
            });
            indexes.push({ name: `${tableName}_${column}_idx`, columns: [column], unique: false });
            locations.set(path, { kind: 'column', table: tableKey, column, field, localized, path });
          } else {
            for (const t of [field.relationTo].flat()) relTargets.add(t);
            locations.set(path, { kind: 'rels', field, localized, path });
          }
          continue;
        }
        if (field.type === 'array' || field.type === 'blocks') {
          collectNestedTargets(field, relTargets);
        }
        if (field.type === 'richText') richTextTargets(field, relTargets);
        cols.push({ name: col, type: columnType(field) });
        locations.set(path, { kind: 'column', table: tableKey, column: col, field, localized, path });
        if (field.unique) {
          indexes.push({
            name: `${tableName}_${col}_unique`,
            columns: localized ? ['_locale', col] : [col],
            unique: true
          });
        } else if (field.index) {
          indexes.push({ name: `${tableName}_${col}_idx`, columns: [col], unique: false });
        }
      }
    };
    walk(entity.fields, '', '');

    if (entity.kind === 'collection' && entity.auth) {
      // Kept out of `locations`: never read into documents, never written from them.
      mainCols.push(...AUTH_COLUMNS);
      mainIndexes.push({ name: `${main}_reset_token_hash_idx`, columns: ['reset_token_hash'], unique: false });
    }
    checkColumnCollisions(main, mainCols);

    addTable({ name: main, columns: mainCols, indexes: mainIndexes });

    let locales = null;
    if (localeCols.length && localeCodes.length) {
      locales = localesName;
      checkColumnCollisions(locales, localeCols);
      addTable({
        name: locales,
        columns: [
          { name: 'id', type: 'serial', primaryKey: true },
          { name: '_parent_id', type: 'id', notNull: true, references: { table: main, column: 'id', onDelete: 'cascade' } },
          { name: '_locale', type: 'text', notNull: true },
          ...localeCols
        ],
        indexes: [
          { name: `${locales}_parent_locale_unique`, columns: ['_parent_id', '_locale'], unique: true },
          ...localeIndexes
        ]
      });
    }

    let rels = null;
    /** @type {Map<string, string>} */
    const relColumns = new Map();
    if (relTargets.size) {
      rels = `${main}_rels`;
      const targetCols = [...relTargets].sort().map((t) => {
        const name = `${toSnakeCase(t)}_id`;
        relColumns.set(t, name);
        return /** @type {ColumnDef} */ ({ name, type: 'text', references: { table: tableOf(t), column: 'id', onDelete: 'cascade' } });
      });
      addTable({
        name: rels,
        columns: [
          { name: 'id', type: 'serial', primaryKey: true },
          { name: 'parent_id', type: 'id', notNull: true, references: { table: main, column: 'id', onDelete: 'cascade' } },
          { name: 'path', type: 'text', notNull: true },
          { name: 'locale', type: 'text' },
          { name: 'order', type: 'integer', notNull: true },
          ...targetCols
        ],
        indexes: [
          { name: `${rels}_parent_idx`, columns: ['parent_id'], unique: false },
          ...targetCols.map((c) => ({ name: `${rels}_${c.name}_idx`, columns: [c.name], unique: false }))
        ]
      });
    }

    /** @type {EntityStorage} */
    const storage = {
      kind: entity.kind,
      slug: entity.slug,
      config: entity,
      main,
      locales,
      rels,
      locations,
      relColumns,
      extractRels: (doc) => extractRels(entity.fields, doc, localeCodes),
      published: null,
      publication: null,
      versions: null
    };

    if (entity.versions) {
      storage.versions = `_${main}_versions`;
      addTable(versionsTable(storage.versions, main));
    }
    if (entity.versions && entity.versions.drafts) {
      storage.published = publishedCopy(storage, { tables, addTable, localeCodes, localeCols, localeIndexes });
    }
    (entity.kind === 'collection' ? collections : globals).set(entity.slug, storage);
  }

  if (config.collections.some((c) => c.auth)) {
    for (const t of authTables()) addTable(t);
  }
  if (config.rateLimit?.store === 'database') addTable(rateLimitTable());
  // Only when something can be scheduled, so that other projects need no migration.
  if ([...config.collections, ...config.globals].some((e) => e.versions && e.versions.drafts && e.versions.drafts.schedule)) {
    addTable(schedulesTable());
  }
  // Likewise only when something is searched.
  if (config.collections.some((c) => c.search)) addTable(searchTable());

  return { tables, collections, globals };
}

/**
 * The published copy of a drafts entity: the same columns under `<table>_published…` names.
 * Its main row's id points at the draft row, so deleting a document removes both. With
 * localization, a locale row exists only for each published locale and carries
 * `_published_at`; without, the main row does.
 */
function publishedCopy(storage, { tables, addTable, localeCodes, localeCols, localeIndexes }) {
  const main = storage.main;
  const pubMain = `${main}_published`;
  const rename = (/** @type {string} */ name) => pubMain + name.slice(main.length);
  const copyIndexes = (/** @type {IndexDef[]} */ list) => list.map((i) => ({ ...i, name: rename(i.name) }));
  const localized = localeCodes.length > 0;

  const draftMain = /** @type {TableDef} */ (tables.get(main));
  addTable({
    name: pubMain,
    columns: [
      ...draftMain.columns.map((c) =>
        c.name === 'id' ? { ...c, references: { table: main, column: 'id', onDelete: /** @type {'cascade'} */ ('cascade') } } : c
      ),
      ...(localized ? [] : [{ name: '_published_at', type: 'timestamp', notNull: true }])
    ],
    indexes: copyIndexes(draftMain.indexes)
  });

  let locales = null;
  if (localized) {
    locales = `${pubMain}_locales`;
    addTable({
      name: locales,
      columns: [
        { name: 'id', type: 'serial', primaryKey: true },
        { name: '_parent_id', type: 'id', notNull: true, references: { table: pubMain, column: 'id', onDelete: 'cascade' } },
        { name: '_locale', type: 'text', notNull: true },
        { name: '_published_at', type: 'timestamp', notNull: true },
        ...localeCols
      ],
      indexes: [
        { name: `${locales}_parent_locale_unique`, columns: ['_parent_id', '_locale'], unique: true },
        ...copyIndexes(localeIndexes)
      ]
    });
  }

  let rels = null;
  if (storage.rels) {
    const draftRels = /** @type {TableDef} */ (tables.get(storage.rels));
    rels = `${pubMain}_rels`;
    addTable({
      name: rels,
      columns: draftRels.columns.map((c) =>
        c.name === 'parent_id' ? { ...c, references: { table: pubMain, column: 'id', onDelete: /** @type {'cascade'} */ ('cascade') } } : c
      ),
      indexes: copyIndexes(draftRels.indexes)
    });
  }

  /** @type {EntityStorage} */
  const copy = {
    ...storage,
    main: pubMain,
    locales,
    rels,
    published: null,
    publication: localized ? 'locales' : 'main',
    versions: null,
    draft: storage
  };
  return copy;
}

/** Version history: one row per saved version, the whole document (all locales) as JSON. */
function versionsTable(name, parent) {
  return /** @type {TableDef} */ ({
    name,
    columns: [
      { name: 'id', type: 'id', primaryKey: true },
      { name: 'parent_id', type: 'id', notNull: true, references: { table: parent, column: 'id', onDelete: 'cascade' } },
      { name: 'created_at', type: 'timestamp', notNull: true },
      { name: 'updated_at', type: 'timestamp', notNull: true },
      { name: 'status', type: 'text', notNull: true },
      { name: 'published_locale', type: 'text' },
      { name: 'autosave', type: 'boolean', notNull: true },
      { name: 'author_collection', type: 'text' },
      { name: 'author_id', type: 'text' },
      { name: 'snapshot', type: 'json', notNull: true }
    ],
    indexes: [{ name: `${name}_parent_created_idx`, columns: ['parent_id', 'created_at'], unique: false }]
  });
}

/** Columns added to the main table of every auth collection. */
export const AUTH_COLUMNS = /** @type {ColumnDef[]} */ ([
  { name: 'password_hash', type: 'text' },
  { name: 'login_attempts', type: 'integer' },
  { name: 'lock_until', type: 'timestamp' },
  { name: 'reset_token_hash', type: 'text' },
  { name: 'reset_expires_at', type: 'timestamp' },
  // Two-factor authentication (src/auth/mfa.js). Secrets are AES-256-GCM encrypted, recovery
  // codes and the sign-in challenge are stored as keyed hashes.
  { name: 'mfa_secret', type: 'text' },
  { name: 'mfa_pending_secret', type: 'text' },
  { name: 'mfa_enabled_at', type: 'timestamp' },
  { name: 'mfa_last_step', type: 'integer' },
  { name: 'mfa_recovery_codes', type: 'text' },
  { name: 'mfa_challenge_hash', type: 'text' },
  { name: 'mfa_challenge_expires_at', type: 'timestamp' }
]);

export const SESSIONS_TABLE = '_gluon_sessions';
export const API_KEYS_TABLE = '_gluon_api_keys';

/**
 * Sessions and API keys. Tokens are stored only as keyed hashes. `user_id` has no foreign key
 * because users can live in any auth collection; deleting a user removes its rows explicitly.
 * @returns {TableDef[]}
 */
function authTables() {
  return [
    {
      name: SESSIONS_TABLE,
      columns: [
        { name: 'id', type: 'id', primaryKey: true },
        { name: 'token_hash', type: 'text', notNull: true },
        { name: 'collection', type: 'text', notNull: true },
        { name: 'user_id', type: 'text', notNull: true },
        { name: 'created_at', type: 'timestamp', notNull: true },
        { name: 'last_used_at', type: 'timestamp', notNull: true },
        { name: 'expires_at', type: 'timestamp', notNull: true },
        { name: 'absolute_expires_at', type: 'timestamp', notNull: true },
        { name: 'user_agent', type: 'text' }
      ],
      indexes: [
        { name: `${SESSIONS_TABLE}_token_hash_unique`, columns: ['token_hash'], unique: true },
        { name: `${SESSIONS_TABLE}_user_idx`, columns: ['collection', 'user_id'], unique: false }
      ]
    },
    {
      name: API_KEYS_TABLE,
      columns: [
        { name: 'id', type: 'id', primaryKey: true },
        { name: 'key_hash', type: 'text', notNull: true },
        { name: 'prefix', type: 'text', notNull: true },
        { name: 'name', type: 'text', notNull: true },
        { name: 'collection', type: 'text', notNull: true },
        { name: 'user_id', type: 'text', notNull: true },
        { name: 'created_at', type: 'timestamp', notNull: true },
        { name: 'last_used_at', type: 'timestamp' }
      ],
      indexes: [
        { name: `${API_KEYS_TABLE}_key_hash_unique`, columns: ['key_hash'], unique: true },
        { name: `${API_KEYS_TABLE}_user_idx`, columns: ['collection', 'user_id'], unique: false }
      ]
    }
  ];
}

export const SCHEDULES_TABLE = '_gluon_schedules';

/**
 * Planned publishes and unpublishes (`versions.drafts.schedule`): at most one per document,
 * locale ('*' without localization) and action.
 * @returns {TableDef}
 */
function schedulesTable() {
  return {
    name: SCHEDULES_TABLE,
    columns: [
      { name: 'id', type: 'id', primaryKey: true },
      { name: 'entity_kind', type: 'text', notNull: true },
      { name: 'entity_slug', type: 'text', notNull: true },
      { name: 'document_id', type: 'text', notNull: true },
      { name: 'locale', type: 'text', notNull: true },
      { name: 'action', type: 'text', notNull: true },
      { name: 'run_at', type: 'timestamp', notNull: true },
      { name: 'created_at', type: 'timestamp', notNull: true },
      { name: 'author_collection', type: 'text' },
      { name: 'author_id', type: 'text' },
      { name: 'attempts', type: 'integer', notNull: true },
      { name: 'retry_at', type: 'timestamp' },
      { name: 'failed_at', type: 'timestamp' },
      { name: 'error', type: 'json' }
    ],
    indexes: [
      { name: `${SCHEDULES_TABLE}_entry_unique`, columns: ['entity_kind', 'entity_slug', 'document_id', 'locale', 'action'], unique: true },
      { name: `${SCHEDULES_TABLE}_run_at_idx`, columns: ['run_at'], unique: false }
    ]
  };
}

export const SEARCH_TABLE = '_gluon_search';

/**
 * The search index: folded text per document, locale ('*' without localization) and stage
 * ('main' or 'published'), and a 'settings' row per collection (document '') that says what the
 * index was built with.
 * @returns {TableDef}
 */
function searchTable() {
  return {
    name: SEARCH_TABLE,
    columns: [
      { name: 'id', type: 'serial', primaryKey: true },
      { name: 'collection', type: 'text', notNull: true },
      { name: 'document_id', type: 'text', notNull: true },
      { name: 'locale', type: 'text', notNull: true },
      { name: 'stage', type: 'text', notNull: true },
      { name: 'title', type: 'text', notNull: true },
      { name: 'body', type: 'text', notNull: true }
    ],
    indexes: [{ name: `${SEARCH_TABLE}_entry_unique`, columns: ['collection', 'document_id', 'locale', 'stage'], unique: true }]
  };
}

export const RATE_LIMITS_TABLE = '_gluon_rate_limits';

/**
 * Rate limit counters shared by every server (`rateLimit.store: 'database'`). One row per key
 * with a fixed window: `reset_at` is when the window ends, in milliseconds since the epoch.
 * @returns {TableDef}
 */
function rateLimitTable() {
  return {
    name: RATE_LIMITS_TABLE,
    columns: [
      { name: 'key', type: 'text', primaryKey: true },
      { name: 'count', type: 'integer', notNull: true },
      { name: 'reset_at', type: 'real', notNull: true }
    ],
    indexes: [{ name: `${RATE_LIMITS_TABLE}_reset_at_idx`, columns: ['reset_at'], unique: false }]
  };
}

/** @typedef {ReturnType<typeof buildTableModel>} TableModel */

function columnType(field) {
  switch (field.type) {
    case 'number':
      return field.integer ? 'integer' : 'real';
    case 'checkbox':
      return 'boolean';
    case 'date':
      return 'timestamp';
    case 'select':
      return field.hasMany ? 'json' : 'text';
    case 'richText':
    case 'array':
    case 'blocks':
    case 'json':
      return 'json';
    default:
      return 'text';
  }
}

function collectNestedTargets(field, targets) {
  const visit = (fields) => {
    for (const f of dataFields(fields)) {
      if (isRelationshipField(f)) for (const t of [f.relationTo].flat()) targets.add(t);
      else if (f.type === 'richText') richTextTargets(f, targets);
      else if (f.type === 'group' || f.type === 'array') visit(f.fields);
      else if (f.type === 'blocks') for (const b of f.blocks) visit(b.fields);
    }
  };
  if (field.type === 'array') visit(field.fields);
  else for (const b of field.blocks) visit(b.fields);
}

/** Collections a rich text field can link to or embed. */
function richTextTargets(field, targets) {
  for (const t of [...(field.features?.internalLinks ?? []), ...(field.features?.uploads ?? [])]) targets.add(t);
}

function checkColumnCollisions(table, cols) {
  const seen = new Set();
  for (const c of cols) {
    if (seen.has(c.name)) {
      throw new Error(`Gluon: table "${table}" would get two columns named "${c.name}". Rename one of the fields (group fields are stored as <group>_<field>).`);
    }
    seen.add(c.name);
  }
}

/**
 * Every relationship value in a storage document, as rows for the rels table: hasMany and
 * polymorphic relationships (their only storage), and relationships inside arrays and blocks
 * (mirrored from the JSON, for integrity and reverse lookups).
 * @param {any[]} fields
 * @param {Record<string, any>} doc  storage document (localized values as { [locale]: value })
 * @param {string[]} localeCodes
 * @returns {RelRow[]}
 */
export function extractRels(fields, doc, localeCodes) {
  /** @type {RelRow[]} */
  const rows = [];

  const pushValue = (field, value, path, locale) => {
    if (value === null || value === undefined) return;
    const list = field.hasMany ? (Array.isArray(value) ? value : []) : [value];
    list.forEach((item, order) => {
      const ref = normalizeRef(field, item);
      if (ref) rows.push({ path, locale, order, relationTo: ref.relationTo, value: ref.value });
    });
  };

  /** Links and embedded files in rich text, under the field's path + RICH_TEXT_SUFFIX. */
  const pushRichText = (value, path, locale) => {
    richTextRefs(value).forEach((ref, order) => {
      rows.push({ path: `${path}${RICH_TEXT_SUFFIX}`, locale, order, relationTo: ref.relationTo, value: ref.value });
    });
  };

  /** Inside JSON (array rows, blocks): every relationship is mirrored. */
  const walkJson = (fields, data, path, locale) => {
    if (!data || typeof data !== 'object') return;
    for (const f of dataFields(fields)) {
      const value = data[f.name];
      const p = `${path}.${f.name}`;
      if (isRelationshipField(f)) pushValue(f, value, p, locale);
      else if (f.type === 'richText') pushRichText(value, p, locale);
      else if (f.type === 'group') walkJson(f.fields, value, p, locale);
      else if (f.type === 'array' && Array.isArray(value)) value.forEach((row, i) => walkJson(f.fields, row, `${p}.${i}`, locale));
      else if (f.type === 'blocks' && Array.isArray(value)) {
        value.forEach((row, i) => {
          const block = f.blocksBySlug?.get(row?.blockType);
          if (block) walkJson(block.fields, row, `${p}.${i}`, locale);
        });
      }
    }
  };

  /** Column-stored level (top level and groups). */
  const walk = (fields, data, path) => {
    if (!data || typeof data !== 'object') return;
    for (const f of dataFields(fields)) {
      if (f.system) continue;
      const p = path ? `${path}.${f.name}` : f.name;
      const raw = data[f.name];
      const perLocale = f.localized && f.type !== 'group'
        ? localeCodes.map((l) => [l, raw?.[l]])
        : [[null, raw]];
      if (f.type === 'group') {
        walk(f.fields, raw, p);
        continue;
      }
      for (const [locale, value] of perLocale) {
        if (isRelationshipField(f)) {
          if (f.hasMany || f.polymorphic) pushValue(f, value, p, locale);
        } else if (f.type === 'richText') {
          pushRichText(value, p, locale);
        } else if (f.type === 'array' && Array.isArray(value)) {
          value.forEach((row, i) => walkJson(f.fields, row, `${p}.${i}`, locale));
        } else if (f.type === 'blocks' && Array.isArray(value)) {
          value.forEach((row, i) => {
            const block = f.blocksBySlug?.get(row?.blockType);
            if (block) walkJson(block.fields, row, `${p}.${i}`, locale);
          });
        }
      }
    }
  };

  walk(fields, doc, '');
  return rows;
}

/**
 * Normalize one relationship value to { relationTo, value }, accepting an id, a populated
 * document, or { relationTo, value } for polymorphic fields.
 * @returns {{ relationTo: string, value: string } | null}
 */
export function normalizeRef(field, item) {
  if (item === null || item === undefined) return null;
  if (field.polymorphic) {
    if (typeof item !== 'object' || typeof item.relationTo !== 'string') return null;
    const value = typeof item.value === 'object' && item.value ? item.value.id : item.value;
    return typeof value === 'string' ? { relationTo: item.relationTo, value } : null;
  }
  const value = typeof item === 'object' ? item.id : item;
  return typeof value === 'string' ? { relationTo: field.relationTo, value } : null;
}
