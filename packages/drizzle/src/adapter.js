import { and, desc, eq, inArray, isNotNull, isNull, lt, or, count as countFn } from 'drizzle-orm';
import { compileSort, compileWhere, trashCond } from './query.js';

/**
 * The part of a Gluon database adapter that is the same for every SQL dialect: reading and
 * writing documents through Drizzle, given the table model built by the core.
 *
 * Documents cross this boundary in *storage shape*: localized fields hold `{ [locale]: value }`
 * maps, relationships hold ids (or `{ relationTo, value }` when polymorphic). Locale fallback,
 * access control and population all happen in the core.
 *
 * @param {Object} options
 * @param {any} options.db        Drizzle database
 * @param {any} options.dialect
 * @param {any} options.model     Gluon table model
 * @param {Record<string, any>} options.schema  Drizzle tables by name
 * @param {string[]} options.localeCodes
 */
export function createDocumentStore({ db, dialect, model, schema, localeCodes }) {
  const conn = (tx) => tx ?? db;

  /** Map driver errors (unique violations…) to Gluon's neutral error shapes. */
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      const mapped = dialect.mapError(err);
      if (mapped) throw mapped;
      throw err;
    }
  };

  function queryContext(entity, locale, tx, requireLocale = false) {
    const main = schema[entity.main];
    const loc = entity.locales && locale ? dialect.alias(schema[entity.locales], '_loc') : null;
    return { db: conn(tx), schema, dialect, model, entity, main, loc, locale, requireLocale, aliases: { n: 0 } };
  }

  /**
   * Join the locale row used for filtering and sorting. On a published copy with
   * `requireLocale`, an inner join: only documents published in that locale.
   */
  function withLocaleJoin(q, ctx) {
    if (!ctx.loc) return q;
    const on = and(eq(ctx.loc._parent_id, ctx.main.id), eq(ctx.loc._locale, ctx.locale));
    return ctx.requireLocale ? q.innerJoin(ctx.loc, on) : q.leftJoin(ctx.loc, on);
  }

  /**
   * Load full storage documents by id, keeping the order of `ids`.
   * @param {any} entity
   * @param {string[]} ids
   * @param {{ locales?: string[], tx?: any }} [options]
   */
  async function loadDocs(entity, ids, { locales = localeCodes, tx } = {}) {
    if (!ids.length) return [];
    const c = conn(tx);
    const main = schema[entity.main];
    const rows = await c.select().from(main).where(inArray(main.id, ids));
    const byId = new Map(rows.map((r) => [r.id, { main: r, locales: new Map(), rels: [] }]));

    if (entity.locales && locales.length) {
      const lt = schema[entity.locales];
      const locRows = await c
        .select()
        .from(lt)
        .where(and(inArray(lt._parent_id, ids), inArray(lt._locale, locales)));
      for (const r of locRows) byId.get(r._parent_id)?.locales.set(r._locale, r);
    }
    if (entity.rels) {
      const rt = schema[entity.rels];
      const relRows = await c
        .select()
        .from(rt)
        .where(and(inArray(rt.parent_id, ids), or(isNull(rt.locale), inArray(rt.locale, locales.length ? locales : ['']))))
        .orderBy(rt.order);
      for (const r of relRows) byId.get(r.parent_id)?.rels.push(r);
    }

    return ids.filter((id) => byId.has(id)).map((id) => assemble(entity, byId.get(id), locales));
  }

  /** Build a storage document from its rows. */
  function assemble(entity, { main, locales: locRows, rels }, locales) {
    /** @type {Record<string, any>} */
    const doc = {};
    for (const loc of entity.locations.values()) {
      let value;
      if (loc.kind === 'column') {
        const read = (row) => readColumn(loc, row?.[loc.column]);
        value = loc.table === 'main' ? read(main) : Object.fromEntries(locales.map((l) => [l, read(locRows.get(l))]));
      } else {
        const rowsAt = rels.filter((r) => r.path === loc.path);
        const build = (list) => {
          const refs = list.map((r) => toRef(entity, loc.field, r)).filter((x) => x !== null);
          return loc.field.hasMany ? refs : (refs[0] ?? null);
        };
        value = loc.localized
          ? Object.fromEntries(locales.map((l) => [l, build(rowsAt.filter((r) => r.locale === l))]))
          : build(rowsAt.filter((r) => r.locale === null));
      }
      setPath(doc, loc.path, value);
    }
    if (entity.publication === 'main') doc._publishedAt = main._published_at ? dialect.normalizeTimestamp(main._published_at) : null;
    if (entity.publication === 'locales') {
      doc._publishedAt = Object.fromEntries(
        locales.map((l) => {
          const at = locRows.get(l)?._published_at;
          return [l, at ? dialect.normalizeTimestamp(at) : null];
        })
      );
    }
    return doc;
  }

  function readColumn(loc, raw) {
    if (raw === undefined) return null;
    if (loc.field.type === 'date' || loc.path === 'createdAt' || loc.path === 'updatedAt') {
      return raw === null ? null : dialect.normalizeTimestamp(raw);
    }
    return raw;
  }

  function toRef(entity, field, row) {
    for (const [slug, column] of entity.relColumns) {
      if (row[column] !== null && row[column] !== undefined) {
        if (field.polymorphic) return { relationTo: slug, value: row[column] };
        return slug === field.relationTo ? row[column] : null;
      }
    }
    return null;
  }

  /** Main-table row values and one row per locale, from a storage document. */
  function toRows(entity, doc) {
    /** @type {Record<string, any>} */
    const main = { id: doc.id, created_at: doc.createdAt, updated_at: doc.updatedAt };
    if (entity.publication === 'main') main._published_at = doc._publishedAt;
    /** @type {Record<string, Record<string, any>>} */
    const perLocale = Object.fromEntries(localeCodes.map((l) => [l, {}]));
    for (const loc of entity.locations.values()) {
      if (loc.kind !== 'column' || loc.field.system) continue;
      const value = getPath(doc, loc.path);
      if (loc.table === 'main') main[loc.column] = toColumnValue(loc, value);
      else for (const l of localeCodes) perLocale[l][loc.column] = toColumnValue(loc, value?.[l]);
    }
    return { main, perLocale };
  }

  function toColumnValue(loc, value) {
    if (value === undefined) return null;
    if (loc.field.type === 'relationship' || loc.field.type === 'upload') {
      return value && typeof value === 'object' ? (value.id ?? null) : value;
    }
    return value;
  }

  async function writeChildren(entity, doc, c, { replace }) {
    const id = doc.id;
    if (entity.locales) {
      const lt = schema[entity.locales];
      if (replace) await c.delete(lt).where(eq(lt._parent_id, id));
      const { perLocale } = toRows(entity, doc);
      // A published copy has rows only for the locales that are published.
      const codes = entity.publication === 'locales' ? localeCodes.filter((l) => doc._publishedAt?.[l]) : localeCodes;
      const rows = codes.map((l) => ({
        _parent_id: id,
        _locale: l,
        ...perLocale[l],
        ...(entity.publication === 'locales' ? { _published_at: doc._publishedAt[l] } : {})
      }));
      if (rows.length) await c.insert(lt).values(rows);
    }
    if (entity.rels) {
      const rt = schema[entity.rels];
      if (replace) await c.delete(rt).where(eq(rt.parent_id, id));
      const keep = (/** @type {any} */ r) => entity.publication !== 'locales' || r.locale === null || Boolean(doc._publishedAt?.[r.locale]);
      const rows = entity.extractRels(doc).filter(keep).map((r) => {
        const column = entity.relColumns.get(r.relationTo);
        return { parent_id: id, path: r.path, locale: r.locale, order: r.order, [column]: r.value };
      });
      if (rows.length) await c.insert(rt).values(rows);
    }
  }

  /** The `where` of a query together with its trash mode. */
  const filter = (where, trash, ctx) => and(compileWhere(where, ctx), trashCond(ctx, ctx.entity, ctx.main, trash));

  async function count({ entity, where, locale = null, requireLocale = false, trash = 'exclude', tx }) {
    const ctx = queryContext(entity, locale, tx, requireLocale);
    const cond = filter(where, trash, ctx);
    let q = withLocaleJoin(ctx.db.select({ n: countFn() }).from(ctx.main), ctx);
    if (cond) q = q.where(cond);
    const [row] = await q;
    return Number(row?.n ?? 0);
  }

  /**
   * The ids a read would find, as a query: for use inside another.
   * @param {{ entity: any, where?: any, locale?: string | null, requireLocale?: boolean, trash?: 'exclude' | 'only' | 'include', tx?: any }} args
   */
  function selectIds({ entity, where = null, locale = null, requireLocale = false, trash = 'exclude', tx }) {
    const ctx = queryContext(entity, locale, tx, requireLocale);
    const cond = filter(where, trash, ctx);
    const q = withLocaleJoin(ctx.db.select({ id: ctx.main.id }).from(ctx.main), ctx);
    return cond ? q.where(cond) : q;
  }

  return {
    count,
    selectIds,

    /**
     * @param {Object} args
     * @param {any} args.entity
     * @param {any} [args.where]   normalized where tree
     * @param {Array<any>} [args.sort]
     * @param {number} [args.limit]  0 = no limit
     * @param {number} [args.offset]
     * @param {string | null} [args.locale]  locale used for filtering/sorting localized fields
     * @param {string[]} [args.locales]      locales to load into the documents
     * @param {boolean} [args.countTotal]
     * @param {boolean} [args.requireLocale]  published copy: only documents published in `locale`
     * @param {'exclude' | 'only' | 'include'} [args.trash]  documents in the trash (default: hidden)
     * @param {any} [args.tx]
     */
    async find({ entity, where, sort = [], limit = 0, offset = 0, locale = null, locales, countTotal = true, requireLocale = false, trash = 'exclude', tx }) {
      const ctx = queryContext(entity, locale, tx, requireLocale);
      const cond = filter(where, trash, ctx);
      let q = withLocaleJoin(ctx.db.select({ id: ctx.main.id }).from(ctx.main), ctx);
      if (cond) q = q.where(cond);
      q = q.orderBy(...compileSort(sort, ctx));
      if (limit > 0) q = q.limit(limit).offset(offset);
      const idRows = await q;
      let totalDocs = idRows.length + offset;
      if (countTotal && (limit > 0 || offset > 0)) {
        totalDocs = await count({ entity, where, locale, requireLocale, trash, tx });
      }
      const docs = await loadDocs(entity, idRows.map((r) => r.id), { locales, tx });
      return { docs, totalDocs };
    },

    /** Ids only (published-status filters). */
    async findIds(args) {
      return (await selectIds(args)).map((r) => r.id);
    },

    /**
     * Until the transaction ends, others that lock or change this document wait. SQLite's writes
     * take turns as a whole, so there is nothing to lock there.
     * @param {{ entity: any, id: string, tx: any }} args
     */
    async lock({ entity, id, tx }) {
      if (!dialect.lockRows) return;
      const main = schema[entity.main];
      await dialect.lockRows(conn(tx).select({ id: main.id }).from(main).where(eq(main.id, id)));
    },

    /**
     * Until the transaction ends, others that lock the same name wait. For what has no row to lock.
     * @param {{ name: string, tx: any }} args
     */
    async lockName({ name, tx }) {
      if (dialect.lockName) await dialect.lockName(conn(tx), name);
    },

    /**
     * By id, trashed documents included.
     * @param {{ entity: any, ids: string[], locales?: string[], tx?: any }} args
     */
    findByIDs({ entity, ids, locales, tx }) {
      return loadDocs(entity, ids, { locales, tx });
    },

    /** @param {{ entity: any, doc: Record<string, any>, tx?: any }} args */
    create({ entity, doc, tx }) {
      return guard(async () => {
        const c = conn(tx);
        await c.insert(schema[entity.main]).values(toRows(entity, doc).main);
        await writeChildren(entity, doc, c, { replace: false });
      });
    },

    /** Replace a document's stored state with `doc` (a full storage document). */
    update({ entity, doc, tx }) {
      return guard(async () => {
        const c = conn(tx);
        const main = schema[entity.main];
        const { id, ...values } = toRows(entity, doc).main;
        await c.update(main).set(values).where(eq(main.id, id));
        await writeChildren(entity, doc, c, { replace: true });
      });
    },

    /**
     * Set fields only if the row still holds the `expect` values, in one statement. Two
     * simultaneous callers cannot both succeed if `values` changes a field that `expect` checks;
     * otherwise they can. Keys are field names ('state', 'group.field') of unlocalized main-table
     * columns. Writes no audit entry, and with drafts changes only the main row (the draft), not
     * the published copy. Resolves to whether the row was changed.
     * @param {{ entity: any, id: string, expect: Record<string, any>, values: Record<string, any>, tx?: any }} args
     */
    updateIf({ entity, id, expect, values, tx }) {
      return guard(async () => {
        const main = schema[entity.main];
        const column = (/** @type {string} */ name) => {
          const loc = entity.locations.get(name);
          if (loc?.kind !== 'column' || loc.table !== 'main') throw new Error(`updateIf: cannot use "${name}".`);
          return loc;
        };
        const conds = [eq(main.id, id)];
        for (const [name, value] of Object.entries(expect)) {
          const loc = column(name);
          const stored = toColumnValue(loc, value);
          conds.push(stored === null ? isNull(main[loc.column]) : eq(main[loc.column], stored));
        }
        /** @type {Record<string, any>} */
        const set = {};
        for (const [name, value] of Object.entries(values)) {
          const loc = column(name);
          set[loc.column] = toColumnValue(loc, value);
        }
        set.updated_at = new Date().toISOString();
        const rows = await conn(tx).update(main).set(set).where(and(...conds)).returning({ id: main.id });
        return rows.length > 0;
      });
    },

    /**
     * Move a document to the trash (`deletedAt`: an ISO date) or take it out (null), in one
     * conditional statement: of two simultaneous callers only one succeeds. Nothing else changes,
     * `updatedAt` included. Resolves to whether the row was changed.
     * @param {{ entity: any, id: string, deletedAt: string | null, tx?: any }} args
     */
    setTrashed({ entity, id, deletedAt, tx }) {
      return guard(async () => {
        const main = schema[entity.main];
        const rows = await conn(tx)
          .update(main)
          .set({ deleted_at: deletedAt })
          .where(and(eq(main.id, id), deletedAt === null ? isNotNull(main.deleted_at) : isNull(main.deleted_at)))
          .returning({ id: main.id });
        return rows.length > 0;
      });
    },

    /**
     * Delete permanently. With `trashed`, only while the document is in the trash, and with
     * `before` only if it was moved there before that date. Resolves to whether a row was deleted.
     * @param {{ entity: any, id: string, trashed?: true, before?: string, tx?: any }} args
     */
    delete({ entity, id, trashed, before, tx }) {
      return guard(async () => {
        const main = schema[entity.main];
        const conds = [eq(main.id, id)];
        if (trashed) conds.push(isNotNull(main.deleted_at));
        if (before) conds.push(lt(main.deleted_at, before));
        const rows = await conn(tx).delete(main).where(and(...conds)).returning({ id: main.id });
        return rows.length > 0;
      });
    },

    /** The single stored document of a global, or null if it was never saved. */
    async findGlobal({ entity, locales, tx }) {
      const main = schema[entity.main];
      const [row] = await conn(tx).select({ id: main.id }).from(main).limit(1);
      if (!row) return null;
      const [doc] = await loadDocs(entity, [row.id], { locales, tx });
      return doc ?? null;
    },

    /**
     * Rows in any rels table that point at a document, for cleaning up references that live
     * inside JSON (arrays, blocks) when that document is deleted.
     * @returns {Promise<Array<{ entity: any, parentId: string, path: string, locale: string | null }>>}
     */
    async findReferences({ targetSlug, id, tx }) {
      const out = [];
      const all = [...model.collections.values(), ...model.globals.values()];
      for (const entity of [...all, ...all.map((e) => e.published).filter(Boolean)]) {
        const column = entity.relColumns.get(targetSlug);
        if (!entity.rels || !column) continue;
        const rt = schema[entity.rels];
        const rows = await conn(tx)
          .select({ parentId: rt.parent_id, path: rt.path, locale: rt.locale })
          .from(rt)
          .where(eq(rt[column], id));
        for (const r of rows) out.push({ entity, ...r });
      }
      return out;
    },

    // --- version history (entities with `versions`) -------------------------------------------

    /**
     * @param {{ entity: any, version: { id: string, parentId: string, createdAt: string, updatedAt: string,
     *   status: string, publishedLocale: string | null, autosave: boolean, authorCollection: string | null,
     *   authorId: string | null, snapshot: any }, tx?: any }} args
     */
    insertVersion({ entity, version: v, tx }) {
      return conn(tx)
        .insert(schema[entity.versions])
        .values({
          id: v.id,
          parent_id: v.parentId,
          created_at: v.createdAt,
          updated_at: v.updatedAt,
          status: v.status,
          published_locale: v.publishedLocale,
          autosave: v.autosave,
          author_collection: v.authorCollection,
          author_id: v.authorId,
          snapshot: v.snapshot
        });
    },

    /** Replace an autosave version's content in place. */
    updateVersion({ entity, id, values, tx }) {
      const t = schema[entity.versions];
      /** @type {Record<string, any>} */
      const set = {};
      if ('snapshot' in values) set.snapshot = values.snapshot;
      if ('updatedAt' in values) set.updated_at = values.updatedAt;
      if ('authorCollection' in values) set.author_collection = values.authorCollection;
      if ('authorId' in values) set.author_id = values.authorId;
      return conn(tx).update(t).set(set).where(eq(t.id, id));
    },

    /**
     * Versions of one document, newest first.
     * @param {{ entity: any, parentId: string, limit?: number, offset?: number, withSnapshot?: boolean, tx?: any }} args
     */
    async findVersions({ entity, parentId, limit = 0, offset = 0, withSnapshot = false, tx }) {
      const t = schema[entity.versions];
      const cols = {
        id: t.id,
        parent_id: t.parent_id,
        created_at: t.created_at,
        updated_at: t.updated_at,
        status: t.status,
        published_locale: t.published_locale,
        autosave: t.autosave,
        author_collection: t.author_collection,
        author_id: t.author_id,
        ...(withSnapshot ? { snapshot: t.snapshot } : {})
      };
      let q = conn(tx).select(cols).from(t).where(eq(t.parent_id, parentId)).orderBy(desc(t.created_at), desc(t.id));
      if (limit > 0) q = q.limit(limit).offset(offset);
      const rows = await q;
      const [{ n }] = await conn(tx).select({ n: countFn() }).from(t).where(eq(t.parent_id, parentId));
      return { versions: rows.map(versionRow), totalDocs: Number(n) };
    },

    /** One version, with its snapshot. */
    async findVersion({ entity, id, tx }) {
      const t = schema[entity.versions];
      const [row] = await conn(tx).select().from(t).where(eq(t.id, id)).limit(1);
      return row ? versionRow(row) : null;
    },

    /** @param {{ entity: any, ids: string[], tx?: any }} args */
    async deleteVersions({ entity, ids, tx }) {
      if (!ids.length) return;
      const t = schema[entity.versions];
      await conn(tx).delete(t).where(inArray(t.id, ids));
    },

    /** Run `fn(tx)` in a transaction. */
    transaction(fn) {
      return db.transaction(fn);
    },

    /** Raw SQL, for migrations and tests. */
    run(statement, tx) {
      return dialect.execute(conn(tx), statement);
    }
  };
}

/** A version row in camelCase. */
function versionRow(r) {
  return {
    id: r.id,
    parent: r.parent_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    status: r.status,
    publishedLocale: r.published_locale ?? null,
    autosave: Boolean(r.autosave),
    author: r.author_id ? { collection: r.author_collection, id: r.author_id } : null,
    ...(r.snapshot !== undefined ? { snapshot: typeof r.snapshot === 'string' ? JSON.parse(r.snapshot) : r.snapshot } : {})
  };
}

/** @param {Record<string, any>} obj @param {string} path */
export function getPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** @param {Record<string, any>} obj @param {string} path @param {any} value */
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (const key of keys.slice(0, -1)) {
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[keys[keys.length - 1]] = value;
}
