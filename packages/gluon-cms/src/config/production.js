/**
 * Checks that only run when NODE_ENV=production (and the server is starting, not being built).
 * They keep development conveniences (example secrets, plain-HTTP addresses, schema push,
 * localhost CORS origins) out of a deployed site. Every problem says how to fix it.
 *
 * Kept apart from sanitize.js so the production rules can be read, tested and extended in one
 * place. `sanitizeConfig` calls `checkProductionConfig`.
 */

/** Environment variable that allows a plain-HTTP public address in production. */
export const ALLOW_INSECURE_HTTP = 'GLUON_ALLOW_INSECURE_HTTP';

const MAKE_SECRET = `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`;

/**
 * Values published in this repository (examples, docs, `.env.example`, test fixtures). A secret
 * found here is known to everyone, however long it is.
 */
export const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'example-dev-secret-not-for-production-0000',
  'dev-only-secret-change-me-0123456789abcdef',
  'test-secret-that-is-at-least-32-characters',
  'a-test-secret-that-is-long-enough-1234567',
  'replace-me-with-a-random-secret-of-32-or-more-characters',
  'replace-me-with-a-different-random-value-of-32-or-more-characters'
]);

/**
 * Words that mark a value as a placeholder rather than a random secret. Six letters or more,
 * so a random base64 value practically never contains one by chance.
 */
const PLACEHOLDER_WORDS = [
  'secret', 'changeme', 'change-me', 'change_me', 'replace', 'placeholder', 'example', 'password',
  'not-for-production', 'notforproduction', 'development', 'default', 'sample', 'insecure', 'your-', 'your_'
];

/**
 * What a secret must reach. `bits` is the lowest estimated entropy (randomBytes(32) in base64url is
 * ~190), `distinct` the fewest different characters, and `run` how many characters may not be part
 * of runs of six or more ("aaaaaa", "123456").
 */
const LIMITS = { bits: 100, distinct: 10, run: 6 };

/**
 * The same for hex. With 16 characters to draw from, good random values repeat themselves more: by
 * the limits above, 1 in 10,000 values of `randomBytes(32)` and 1 in 900 of `openssl rand -hex 16`
 * would be refused, and the site would not start.
 */
const HEX_LIMITS = { bits: 85, distinct: 8, run: 10 };

/** Hex in one case. Digits alone are not taken for hex: random hex practically always has a letter. */
const isHex = (/** @type {string} */ value) => /^([0-9a-f]+|[0-9A-F]+)$/.test(value) && /[a-f]/i.test(value);

/**
 * Why a secret is not good enough for production, or null when it is.
 * @param {unknown} value
 * @returns {string | null}
 */
export function weakSecretReason(value) {
  if (typeof value !== 'string' || value === '') return 'is missing.';
  if (value.length < 32) return `is ${value.length} characters long; it must be at least 32.`;
  if (KNOWN_PLACEHOLDER_SECRETS.has(value)) return 'is a placeholder published in Gluon\'s examples or docs, so everyone knows it.';
  const lower = value.toLowerCase();
  const word = PLACEHOLDER_WORDS.find((w) => lower.includes(w));
  if (word) return `looks like a placeholder (it contains "${word.replace(/[-_]$/, '')}"), not a randomly generated value.`;
  const limits = isHex(value) ? HEX_LIMITS : LIMITS;
  const repeated = inLongRuns(value, [0]);
  const consecutive = inLongRuns(value, [1, -1]);
  if (repeated >= limits.run) return 'repeats the same character six or more times in a row.';
  if (isPeriodic(value)) return 'is a short pattern repeated over and over.';
  if (repeated + consecutive >= limits.run) return 'contains a long run of consecutive characters (like "abcdef" or "123456").';
  const distinct = new Set(value).size;
  if (distinct < limits.distinct) return `uses only ${distinct} different characters.`;
  if (estimatedBits(value) < limits.bits) return 'is too predictable (too little variety for its length).';
  return null;
}

/** Shannon entropy of the characters, times the length: a rough upper bound on the bits. */
function estimatedBits(value) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let perChar = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    perChar -= p * Math.log2(p);
  }
  return perChar * value.length;
}

/** Whether the value is one chunk of up to 16 characters repeated (the last copy may be cut short). */
function isPeriodic(value) {
  for (let p = 1; p <= 16 && p * 2 <= value.length; p++) {
    let same = true;
    for (let i = p; i < value.length && same; i++) same = value[i] === value[i - p];
    if (same) return true;
  }
  return false;
}

/**
 * How many characters are in runs of six or more in which every character follows the one before by
 * the same step: 0 for "aaaaaa", 1 for "abcdef", -1 for "987654".
 * @param {string} value @param {number[]} steps
 */
function inLongRuns(value, steps) {
  let total = 0;
  for (const step of steps) {
    let run = 1;
    for (let i = 1; i <= value.length; i++) {
      if (i < value.length && value.charCodeAt(i) - value.charCodeAt(i - 1) === step) {
        run++;
        continue;
      }
      if (run >= 6) total += run;
      run = 1;
    }
  }
  return total;
}

/**
 * Check a set of distinct secrets: each must be strong, and no two may share a value (a leak of
 * one must not give away another). Exported so other features with their own secret can add it.
 * @param {{ name: string, value: unknown }[]} secrets
 * @param {(where: string, msg: string) => void} problem
 */
export function checkSecrets(secrets, problem) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const { name, value } of secrets) {
    const reason = weakSecretReason(value);
    if (reason) {
      problem(name, `${reason} Generate a fresh random value for each deployment with: ${MAKE_SECRET}`);
      continue;
    }
    const other = seen.get(/** @type {string} */ (value));
    if (other) {
      problem(name, `has the same value as ${other}. Each secret must be generated separately: ${MAKE_SECRET}`);
    } else {
      seen.set(/** @type {string} */ (value), name);
    }
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether an environment flag is switched on ("true", "1" or "yes"). */
export function flagOn(value) {
  return typeof value === 'string' && ['1', 'true', 'yes'].includes(value.trim().toLowerCase());
}

/**
 * Check the config for production. Problems go through `problem`, like the rest of
 * sanitizeConfig, so one ConfigError lists everything.
 * @param {Record<string, any>} input  the user config
 * @param {Record<string, string | undefined>} env
 * @param {(where: string, msg: string) => void} problem
 * @param {{ cli?: boolean, warn?: (msg: string) => void }} [options]
 *   cli: run by the `gluon` command line, which does not serve pages, so the public address
 *   need not be set (it is still checked when it is).
 */
export function checkProductionConfig(input, env, problem, options = {}) {
  const warn = options.warn ?? ((/** @type {string} */ m) => console.warn(m));
  const allowHttp = flagOn(env[ALLOW_INSECURE_HTTP]);

  // --- secrets --------------------------------------------------------------------------------
  // A missing or short `secret` is already reported by sanitizeConfig.
  const secrets = [];
  if (typeof input.secret === 'string' && input.secret.length >= 32) secrets.push({ name: 'secret', value: input.secret });
  if (env.GLUON_SETUP_TOKEN) secrets.push({ name: 'GLUON_SETUP_TOKEN (environment)', value: env.GLUON_SETUP_TOKEN });
  checkSecrets(secrets, problem);

  // --- public address over HTTPS -------------------------------------------------------------
  /** @type {{ name: string, value: string }[]} */
  const origins = [];
  if (input.serverURL !== undefined && input.serverURL !== null) {
    if (typeof input.serverURL !== 'string') problem('serverURL', 'must be a string such as "https://example.com".');
    else origins.push({ name: 'serverURL', value: input.serverURL });
  }
  if (env.ORIGIN) origins.push({ name: 'ORIGIN (environment)', value: env.ORIGIN });
  if (!origins.length && !options.cli) {
    problem(
      'serverURL',
      'the public address of the site is not set. In production set ORIGIN=https://your-site.example in the environment ' +
        '(adapter-node needs it for the admin\'s forms) or serverURL in cms.config.js, so password reset links and cookies use HTTPS.'
    );
  }
  for (const { name, value } of origins) {
    let url;
    try {
      url = new URL(value);
    } catch {
      problem(name, `"${value}" is not a valid address. Use the site's public origin, e.g. https://example.com.`);
      continue;
    }
    if (url.protocol === 'https:') continue;
    if (url.protocol !== 'http:') {
      problem(name, `"${value}" must start with https://.`);
    } else if (allowHttp) {
      warn(`Gluon: ${name} is "${value}" (plain HTTP) and ${ALLOW_INSECURE_HTTP} is set. Sessions and passwords travel unencrypted; use this only for local testing.`);
    } else {
      problem(
        name,
        `"${value}" uses plain HTTP. Serve the site over HTTPS and use its https:// address. ` +
          `(Behind a proxy that terminates TLS, the public address is still https://.) ` +
          `For a local production test only, set ${ALLOW_INSECURE_HTTP}=true.`
      );
    }
  }

  // --- development conveniences ----------------------------------------------------------------
  const push = input.db?.options?.push;
  if (push) {
    problem('db.push', 'push is a development tool and is refused when NODE_ENV=production. Turn it off in production and apply migrations (`gluon migrate` or migrate: \'onStartup\').');
  }
  if (Array.isArray(input.cors)) {
    input.cors.forEach((/** @type {unknown} */ o, /** @type {number} */ i) => {
      if (typeof o !== 'string') return;
      let url;
      try {
        url = new URL(o);
      } catch {
        return; // reported by sanitizeCors
      }
      if (LOOPBACK.has(url.hostname)) {
        problem(`cors[${i}]`, `"${o}" is a development address; remove it from cors in production.`);
      } else if (url.protocol !== 'https:' && !allowHttp) {
        problem(`cors[${i}]`, `"${o}" must use https:// in production.`);
      }
    });
  }
}
