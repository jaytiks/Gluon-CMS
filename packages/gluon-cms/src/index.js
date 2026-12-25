/**
 * gluon-cms — server entry. Never import this from browser code.
 */
export { createCMS } from './local-api.js';
export { withConfigFile } from './cli/config-file.js';
export { slugField } from './fields/index.js';
export { isLoggedIn } from './config/sanitize.js';
export { localDiskStorage } from './uploads/storage.js';
export { redact, redactString, redactUrl, redactHeaders } from './logging/redact.js';
export { logger, setLogOutput } from './logging/logger.js';
export { networkOf } from './http/client-address.js';
export { AUDIT_EVENTS, AUDIT_COLLECTION } from './audit/index.js';
export {
  GluonError,
  ValidationError,
  QueryError,
  Forbidden,
  NotFound,
  Conflict,
  FolderNotEmpty,
  Unauthorized,
  ConfigError
} from './errors.js';

/**
 * Identity function that gives editors autocompletion and type checking for the config.
 * @template T
 * @param {T} config  the config object, or a function of `{ env }` returning it
 * @returns {T}
 */
export function defineConfig(config) {
  return config;
}
