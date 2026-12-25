import { hashToken } from '../auth/crypto.js';

/** How long a live preview cookie lasts; the admin panel renews it each time the panel opens. */
export const PREVIEW_MAX_AGE = 60 * 60;

/**
 * The live preview cookie's value for a session.
 * @param {any} cms
 * @param {string} sessionId
 */
export function previewToken(cms, sessionId) {
  return hashToken(`preview:${sessionId}`, cms.config.secret ?? null);
}
