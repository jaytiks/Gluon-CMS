import { logger } from '../logging/logger.js';
import { redact } from '../logging/redact.js';

/**
 * Checks and tools for `config.email`, the function Gluon sends password reset emails with.
 */

/**
 * At startup in production: say loudly when there are accounts that can ask for a password reset
 * but no way to send the email. (Resets then silently never arrive.)
 * @param {any} config  sanitized config
 * @param {Record<string, string | undefined>} env
 * @returns {boolean} whether a warning was given
 */
export function checkEmailDelivery(config, env) {
  if (env.NODE_ENV !== 'production' || config.email) return false;
  const auth = config.collections.filter((/** @type {any} */ c) => c.auth).map((/** @type {any} */ c) => c.slug);
  if (!auth.length) return false;
  logger.warn(
    [
      '',
      '************************************************************************************',
      '* Gluon: NO EMAIL IS CONFIGURED (config.email), but NODE_ENV=production.',
      `* Password reset emails for ${auth.map((s) => `"${s}"`).join(', ')} will NOT be sent:`,
      '* people who forget their password cannot get back in.',
      '* Set config.email = { from, send } and check it with: npx gluon email:test --to …',
      '************************************************************************************',
      ''
    ].join('\n')
  );
  return true;
}

/**
 * Send one test message through `config.email.send`.
 * @param {any} config  sanitized config
 * @param {{ to: string, subject?: string }} options
 * @returns {Promise<{ ok: true, ms: number } | { ok: false, error: string }>}
 */
export async function sendTestEmail(config, { to, subject }) {
  if (!config.email) return { ok: false, error: 'No email is configured: set config.email = { from, send } in cms.config.js.' };
  if (typeof to !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return { ok: false, error: 'Give a valid address to send the test message to: --to you@example.com' };
  }
  const started = Date.now();
  const sentAt = new Date().toISOString();
  try {
    await config.email.send({
      to,
      from: config.email.from ?? undefined,
      subject: subject ?? 'Gluon CMS test email',
      text: `This is a test message from Gluon CMS, sent at ${sentAt}.\n\nIf you can read it, password reset emails can be delivered.`,
      html: `<p>This is a test message from Gluon CMS, sent at ${sentAt}.</p><p>If you can read it, password reset emails can be delivered.</p>`
    });
  } catch (err) {
    const e = /** @type {any} */ (redact(err));
    return { ok: false, error: e?.message ?? String(e) };
  }
  return { ok: true, ms: Date.now() - started };
}
