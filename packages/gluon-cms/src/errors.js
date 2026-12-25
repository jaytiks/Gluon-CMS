/**
 * Errors thrown by Gluon operations. Every entry point (Local API, REST, admin) maps these the
 * same way, so they carry an HTTP-like `status`.
 */

export class GluonError extends Error {
  /**
   * @param {string} message
   * @param {number} [status]
   */
  constructor(message, status = 500) {
    super(message);
    this.name = new.target.name;
    this.status = status;
  }
}

/**
 * @typedef {{ path: string, message: string, locale?: string | null }} FieldError  `locale`: set when publishing several locales at once
 */

export class ValidationError extends GluonError {
  /**
   * @param {FieldError[]} errors
   * @param {string} [message]
   */
  constructor(errors, message) {
    super(
      message ??
        `The following ${errors.length === 1 ? 'field is' : 'fields are'} invalid: ` +
          errors.map((e) => e.path || '(document)').join(', '),
      400
    );
    /** @type {FieldError[]} */
    this.errors = errors;
  }
}

/** A `where`, `sort` or `select` that refers to unknown or unreadable fields, or bad operators. */
export class QueryError extends GluonError {
  /** @param {string} message */
  constructor(message) {
    super(message, 400);
  }
}

export class Forbidden extends GluonError {
  constructor(message = 'You are not allowed to perform this action.') {
    super(message, 403);
  }
}

export class NotFound extends GluonError {
  constructor(message = 'The requested resource was not found.') {
    super(message, 404);
  }
}

export class Unauthorized extends GluonError {
  constructor(message = 'You must be logged in to perform this action.') {
    super(message, 401);
  }
}

/** The document was changed after the caller read it (`expectedUpdatedAt`); nothing was written. */
export class Conflict extends GluonError {
  /** @param {string | null} updatedAt  the document's current `updatedAt` (null: it does not exist) */
  constructor(updatedAt, message = 'This was changed by someone else after you opened it. Nothing was saved.') {
    super(message, 409);
    this.code = 'conflict';
    this.updatedAt = updatedAt;
  }
}

/** A folder that holds something was to be deleted without its current totals; nothing was deleted. */
export class FolderNotEmpty extends GluonError {
  /** @param {{ folders: number, files: number }} contents  what is in it now, at every level */
  constructor(contents) {
    super('This folder is not empty, or its contents have changed. Nothing was deleted.', 409);
    this.code = 'folder_not_empty';
    this.contents = contents;
  }
}

/** The configuration is invalid. Lists every problem found, with its location in the config. */
export class ConfigError extends GluonError {
  /** @param {string[]} problems */
  constructor(problems) {
    super(
      `Invalid Gluon config (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n` +
        problems.map((p) => `  - ${p}`).join('\n'),
      500
    );
    this.problems = problems;
  }
}
