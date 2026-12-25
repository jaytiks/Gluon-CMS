/**
 * Types for the Local API, keyed by the types `gluon generate:types` writes for your config.
 *
 * This is the one hand-written declaration file in the package: JSDoc cannot declare an
 * interface that an app can extend, and `GeneratedTypes` must be extendable. The generated
 * file contains:
 *
 *   declare module 'gluon-cms/types' { interface GeneratedTypes extends Config {} }
 *
 * Without generated types, documents are typed loosely as `Record<string, any>`.
 */

// biome-ignore lint: an empty interface is the extension point.
export interface GeneratedTypes {}

type AnyDoc = Record<string, any>;
type Lookup<T, K extends string, Fallback> = T extends { [P in K]: infer V } ? V : Fallback;

export type Collections = Lookup<GeneratedTypes, 'collections', Record<string, AnyDoc>>;
export type Globals = Lookup<GeneratedTypes, 'globals', Record<string, AnyDoc>>;
export type Locale = Lookup<GeneratedTypes, 'locale', string>;
export type CollectionSlug = keyof Collections & string;
export type GlobalSlug = keyof Globals & string;

/**
 * A `where` filter: `{ title: { equals: 'x' } }`, `{ or: [ … ] }`, `{ 'author.name': { like: 'a' } }`.
 * In a collection with `search`, `{ _search: { like: 'words' } }` matches the search index.
 */
export type Where = { and?: Where[]; or?: Where[]; _search?: { like: string } } & { [path: string]: any };

/** Data you may write: every field optional (required fields are still checked when saving). */
export type DataOf<T> = { [K in Exclude<keyof T, 'id' | 'createdAt' | 'updatedAt' | '_status' | '_changed'>]?: T[K] } & {
  [extra: string]: unknown;
};

export interface CommonArgs {
  /** The user to act as; omitted or null is an anonymous visitor. */
  user?: AnyDoc | null;
  /** Skip collection and field access checks (trusted server code only). */
  overrideAccess?: boolean;
  /** A locale code; `'all'` (reads) returns every language. */
  locale?: Locale | 'all';
  fallbackLocale?: Locale | 'none';
  /** How many levels of relationships to load. */
  depth?: number;
  /** Which fields to return. */
  select?: Record<string, any>;
  /** Reads: the latest drafts. Writes: save without publishing. */
  draft?: boolean;
  /** The `req` a hook received, to join its transaction, user and context. */
  req?: any;
  /** Shared with every hook in this call. */
  context?: Record<string, any>;
}

export interface PaginatedDocs<T> {
  docs: T[];
  totalDocs: number;
  limit: number;
  page: number;
  totalPages: number;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  prevPage: number | null;
  nextPage: number | null;
}

/** The `search` key of a collection: the title and every text field, or the fields listed. */
export type SearchOption = boolean | { fields?: string[] };

/** A part of a result's title or excerpt. Render it as text, with `<mark>` around a hit. */
export interface SearchPiece {
  text: string;
  hit: boolean;
}

/** One document found, of any searchable collection. Narrow `collection` to type `doc`. */
export type SearchResult<C extends CollectionSlug = CollectionSlug> = {
  [K in C]: {
    collection: K;
    id: string;
    title: string;
    titleParts: SearchPiece[];
    excerpt: SearchPiece[];
    score: number;
    doc: Doc<K>;
  };
}[C];

export interface SearchArgs<C extends CollectionSlug = CollectionSlug> {
  /** What the visitor typed. No words: an empty page. */
  query: string;
  /** Left out: every searchable collection the user may read, except auth and hidden ones. */
  collections?: C[];
  locale?: Locale;
  fallbackLocale?: Locale | 'none';
  /** Drafts where the user may read them, else what is published. */
  draft?: boolean;
  /** 1–100 (default 10). */
  limit?: number;
  page?: number;
  /** How many levels of relationships to load into `doc` (default 0). */
  depth?: number;
  /** The user to act as; omitted or null is an anonymous visitor. */
  user?: AnyDoc | null;
  overrideAccess?: boolean;
  /** The `req` a hook received, to join its transaction, user and context. */
  req?: any;
}

export interface Version<T> {
  id: string;
  parent: string;
  createdAt: string;
  updatedAt: string;
  status: 'draft' | 'published';
  publishedLocale: string | null;
  autosave: boolean;
  author: { collection: string; id: string } | null;
  version?: T;
}

/** A planned publish or unpublish of one language. */
export interface ScheduleEntry {
  /** Null on a site without localization. */
  locale: Locale | null;
  action: 'publish' | 'unpublish';
  /** ISO 8601, UTC. */
  at: string;
  author: { collection: string; id: string } | null;
  /** Set: it failed and is not tried again until it is rescheduled. */
  failedAt: string | null;
  /** Why it failed. */
  errors: { path: string; message: string; locale?: string }[] | null;
}

/** An ISO date with time and zone sets, null cancels, left out leaves as it is. */
export interface ScheduleDates {
  publishAt?: string | null;
  unpublishAt?: string | null;
}

export interface ScheduleResult {
  /** Every planned entry of the document. */
  entries: ScheduleEntry[];
  /** What would stop the draft from being published now (only with a publish date). */
  problems: { path: string; message: string; locale?: string }[];
}

type Doc<C extends CollectionSlug> = Collections[C];
type GlobalDoc<G extends GlobalSlug> = Globals[G];
type Target<C extends CollectionSlug> = { collection: C; global?: never };
type GlobalTarget<G extends GlobalSlug> = { global: G; collection?: never };

/** The Local API returned by `createCMS`. */
export interface CMS {
  config: any;
  model: any;
  adapter: any;
  /** The Drizzle database, for raw queries. Bypasses access control, hooks and validation. */
  db: any;
  env: Record<string, string | undefined>;
  ready(): Promise<void>;
  /** Run `fn` in one database transaction: pass `req` to every call inside it. Joins `options.req`'s. */
  transaction<T>(fn: (args: { req: any }) => T | Promise<T>, options?: { req?: any }): Promise<T>;

  find<C extends CollectionSlug>(
    /** `trash: true` reads the trash and nothing else (needs `read` and `delete` access). */
    args: { collection: C; where?: Where; sort?: string | string[]; limit?: number; page?: number; pagination?: boolean; trash?: boolean } & CommonArgs
  ): Promise<PaginatedDocs<Doc<C>>>;
  findByID<C extends CollectionSlug>(args: { collection: C; id: string; trash?: boolean } & CommonArgs): Promise<Doc<C>>;
  /** Documents of the searchable collections that hold every word, best match first. */
  search<C extends CollectionSlug = CollectionSlug>(args: SearchArgs<C>): Promise<PaginatedDocs<SearchResult<C>>>;
  /** Rebuild the search index of some or all searchable collections; how many documents each had. */
  reindexSearch(args?: { collections?: CollectionSlug[] }): Promise<{ collections: Partial<Record<CollectionSlug, number>> }>;
  count<C extends CollectionSlug>(args: { collection: C; where?: Where; trash?: boolean } & CommonArgs): Promise<{ totalDocs: number }>;
  create<C extends CollectionSlug>(
    args: { collection: C; data: DataOf<Doc<C>>; file?: { data: Uint8Array; name: string; mimeType?: string } } & CommonArgs
  ): Promise<Doc<C>>;
  update<C extends CollectionSlug>(
    args: { collection: C; id: string; data: DataOf<Doc<C>>; autosave?: boolean; file?: { data: Uint8Array; name: string; mimeType?: string }; expectedUpdatedAt?: string } & CommonArgs
  ): Promise<Doc<C>>;
  /** In a collection with `trash`, moves to the trash; `trash: true` deletes permanently from there. */
  /**
   * A folder is deleted with everything in it. Unless it is empty, `contents` must be its current
   * totals at every level, or nothing is deleted (`FolderNotEmpty` has them).
   */
  delete<C extends CollectionSlug>(
    args: { collection: C; id: string; trash?: boolean; contents?: { folders: number; files: number } } & CommonArgs
  ): Promise<Doc<C>>;
  /** Take a document out of the trash, as it was. */
  restore<C extends CollectionSlug>(args: { collection: C; id: string } & CommonArgs): Promise<Doc<C>>;
  /** Permanently delete what has passed its collection's `retentionDays`; how many it deleted. */
  purgeTrash(): Promise<number>;
  findGlobal<G extends GlobalSlug>(args: { slug: G } & CommonArgs): Promise<GlobalDoc<G>>;
  updateGlobal<G extends GlobalSlug>(
    args: { slug: G; data: DataOf<GlobalDoc<G>>; autosave?: boolean; expectedUpdatedAt?: string | null } & CommonArgs
  ): Promise<GlobalDoc<G>>;

  publish<C extends CollectionSlug>(args: Target<C> & { id: string } & CommonArgs): Promise<Doc<C>>;
  publish<G extends GlobalSlug>(args: GlobalTarget<G> & CommonArgs): Promise<GlobalDoc<G>>;
  unpublish<C extends CollectionSlug>(args: Target<C> & { id: string } & CommonArgs): Promise<Doc<C>>;
  unpublish<G extends GlobalSlug>(args: GlobalTarget<G> & CommonArgs): Promise<GlobalDoc<G>>;
  /** Plan publishing and unpublishing (`versions.drafts.schedule`); needs `update` access. */
  schedule<C extends CollectionSlug>(args: Target<C> & { id: string } & ScheduleDates & CommonArgs): Promise<ScheduleResult>;
  schedule<G extends GlobalSlug>(args: GlobalTarget<G> & ScheduleDates & CommonArgs): Promise<ScheduleResult>;
  /** Every language, by date; needs `readVersions` access. */
  findSchedule<C extends CollectionSlug>(args: Target<C> & { id: string } & CommonArgs): Promise<ScheduleEntry[]>;
  findSchedule<G extends GlobalSlug>(args: GlobalTarget<G> & CommonArgs): Promise<ScheduleEntry[]>;
  /** Carry out what is due now, as the background run does. */
  runSchedules(): Promise<{ done: number; failed: number; retrying: number }>;
  findVersions<C extends CollectionSlug>(
    args: Target<C> & { id: string; limit?: number; page?: number } & CommonArgs
  ): Promise<PaginatedDocs<Version<Doc<C>>>>;
  findVersions<G extends GlobalSlug>(args: GlobalTarget<G> & { limit?: number; page?: number } & CommonArgs): Promise<PaginatedDocs<Version<GlobalDoc<G>>>>;
  findVersionByID<C extends CollectionSlug>(args: Target<C> & { id: string } & CommonArgs): Promise<Version<Doc<C>>>;
  findVersionByID<G extends GlobalSlug>(args: GlobalTarget<G> & { id: string } & CommonArgs): Promise<Version<GlobalDoc<G>>>;
  restoreVersion<C extends CollectionSlug>(args: Target<C> & { id: string } & CommonArgs): Promise<Doc<C>>;
  restoreVersion<G extends GlobalSlug>(args: GlobalTarget<G> & { id: string } & CommonArgs): Promise<GlobalDoc<G>>;

  /** With two-factor authentication on, resolves to a pending sign-in (MfaChallenge) instead. */
  login(args: { collection: CollectionSlug; email: string; password: string; userAgent?: string }): Promise<SignedIn | MfaChallenge>;
  logout(args: { token: string }): Promise<void>;
  verifySession(token: string): Promise<{ user: AnyDoc; session: { id: string; expiresAt: string }; refreshed: boolean } | null>;
  forgotPassword(args: { collection: CollectionSlug; email: string; origin?: string; locale?: string }): Promise<void>;
  resetPassword(args: { collection: CollectionSlug; token: string; password: string; userAgent?: string }): Promise<SignedIn | MfaChallenge>;
  needsFirstUser(): Promise<boolean>;
  registerFirstUser(args: { data: AnyDoc; userAgent?: string; setupToken?: string; overrideAccess?: boolean }): Promise<SignedIn>;
  /** The key itself is returned only here, once. */
  createApiKey(args: { user: AnyDoc; name: string }): Promise<{ id: string; name: string; prefix: string; createdAt: string; key: string }>;
  listApiKeys(args: { user: AnyDoc }): Promise<AnyDoc[]>;
  revokeApiKey(args: { user: AnyDoc; id: string }): Promise<void>;
  lockStatus(args: { collection: CollectionSlug; id: string; user: AnyDoc }): Promise<{ locked: boolean; lockUntil: string | null }>;
  unlock(args: { collection: CollectionSlug; id: string; user: AnyDoc }): Promise<void>;
  revokeSessions(args: { collection: CollectionSlug; id: string; user: AnyDoc; keepSessionId?: string | null }): Promise<number>;
  countSessions(args: { collection: CollectionSlug; id: string; user: AnyDoc }): Promise<number>;
  /** The second sign-in step: a code from the authenticator app, or a recovery code. */
  verifyMfaLogin(args: { collection: CollectionSlug; token: string; code: string; userAgent?: string }): Promise<
    SignedIn & { usedRecoveryCode: boolean; recoveryCodesLeft: number }
  >;
  mfaStatus(args: { user: AnyDoc }): Promise<{
    available: boolean;
    enabled: boolean;
    enabledAt: string | null;
    required: boolean;
    pending: boolean;
    recoveryCodesLeft: number;
  }>;
  /** Start enrolment: the secret (base32) and the otpauth:// URI for the authenticator app. */
  beginMfaSetup(args: { user: AnyDoc }): Promise<{ secret: string; uri: string }>;
  getMfaSetup(args: { user: AnyDoc }): Promise<{ secret: string; uri: string } | null>;
  /** Confirm enrolment with a code. The recovery codes are returned only here, once. */
  enableMfa(args: { user: AnyDoc; code: string; keepSessionId?: string | null }): Promise<{ recoveryCodes: string[] }>;
  disableMfa(args: { user: AnyDoc; password: string; code: string }): Promise<void>;
  regenerateRecoveryCodes(args: { user: AnyDoc; code: string }): Promise<{ recoveryCodes: string[] }>;
  /** An admin turns off another user's two-factor authentication. */
  resetMfa(args: { collection: CollectionSlug; id: string; user: AnyDoc }): Promise<void>;
  mfaSetupRequired(user: AnyDoc | null): Promise<boolean>;
  hasDocAccess(args: { collection: CollectionSlug; id: string; operation: 'read' | 'update' | 'delete'; user?: AnyDoc | null }): Promise<boolean>;
  authenticate(request: Request): Promise<{ user: AnyDoc | null; session: AnyDoc | null; [key: string]: any }>;

  /** The REST API handler mounted by `gluon-cms/sveltekit/rest`. */
  rest(request: Request, ctx?: any): Promise<Response>;
  /** The SvelteKit handle hook: `export const handle = cms.handle` in hooks.server.js. */
  handle(input: { event: any; resolve: (event: any, opts?: any) => Promise<Response> }): Promise<Response>;
  rateLimiter: any;
  /** The visitor's IP address for a SvelteKit request event, using `trustedProxies`; null when unknown. */
  clientAddress(event: any): string | null;
  /** The audit log (see docs/audit-log.md). */
  audit: {
    enabled: boolean;
    failures: number;
    record(event: { type: string; [key: string]: any }): AnyDoc | null;
    purge(): Promise<number>;
  };
  /** Rebuilds of a statically generated site after content changes (see docs/deployment.md). */
  rebuild: {
    enabled: boolean;
    /** Whether the app renders its static pages again itself (`rebuild.inApp`). */
    readonly inApp: boolean;
    /** Whether changes can be acted on: with `inApp`, only when started with `gluon start`. */
    readonly connected: boolean;
    /** How many changes are waiting for the next rebuild. */
    readonly pending: number;
    failures: number;
    /** Whether a rebuild request is in flight. */
    readonly busy: boolean;
    /** The last rebuild request of this process, or null. */
    readonly last: { at: string; reason: RebuildBatch['reason']; count: number; ok: boolean } | null;
    schedule(change: RebuildChange): void;
    /**
     * Request a rebuild now; resolves to whether the request succeeded. Recorded in the audit
     * log as `site.rebuild` with `user` as the actor. Does not check `rebuild.access`.
     */
    now(options?: { user?: any }): Promise<boolean>;
    /** Send pending changes at once instead of waiting. */
    flush(): Promise<void>;
    /** Used by `cms.close()`: `flush()`, but with `inApp` it only waits for a running refresh. */
    close(): Promise<void>;
  };
  background(promise: Promise<any>): void;
  settle(): Promise<void>;
  close(): Promise<void>;
}

/** A write that changed what a statically generated site shows. */
export interface RebuildChange {
  collection?: string;
  global?: string;
  id: string | null;
  /** `restore` is an old version copied back; `trash` and `untrash` are the trash. */
  operation: 'create' | 'update' | 'delete' | 'publish' | 'unpublish' | 'restore' | 'trash' | 'untrash';
  locale: string | null;
}

/** What `rebuild.trigger`, `rebuild.body` and `rebuild.onError` receive. */
export interface RebuildBatch {
  reason: 'content' | 'manual' | 'start' | 'retry';
  /** Every change since the last rebuild. */
  count: number;
  /** The first 100 of them. */
  changes: RebuildChange[];
}

/** A new session: set `token` as the session cookie. */
export interface SignedIn {
  user: AnyDoc;
  token: string;
  expiresAt: string;
  sessionId: string;
}

/** A correct password for an account with two-factor authentication: send `mfaToken` with a code to `verifyMfaLogin`. */
export interface MfaChallenge {
  user: null;
  mfaRequired: true;
  mfaToken: string;
  expiresAt: string;
}

/** Rich text as stored: a ProseMirror document (see docs/fields.md). */
export interface RichTextDocument {
  type: 'doc';
  content?: RichTextNode[];
}
export interface RichTextNode {
  type: string;
  attrs?: Record<string, any>;
  content?: RichTextNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> }[];
}

/** An image size made on upload. */
export interface UploadSize {
  filename: string;
  width: number;
  height: number;
  mimeType: string;
  filesize: number;
  url: string;
}

/** `locals.cms`: the Local API as the visitor, in the page's language (and their drafts in preview). */
export type RequestCMS = Pick<CMS, 'find' | 'findByID' | 'search' | 'count' | 'create' | 'update' | 'delete' | 'restore' | 'findGlobal' | 'updateGlobal'> & {
  user: AnyDoc | null;
  preview: boolean;
  locale: Locale | null;
};

/**
 * What `cms.handle` puts on `event.locals`. In your `src/app.d.ts`:
 *
 *   declare global { namespace App { interface Locals extends GluonLocals {} } }
 */
export interface GluonLocals {
  user: AnyDoc | null;
  cms: RequestCMS;
  /** The page's language, from the address. Null on admin and API paths, or without localization. */
  locale: Locale | null;
  /** True while an editor has live preview open. */
  preview: boolean;
}
