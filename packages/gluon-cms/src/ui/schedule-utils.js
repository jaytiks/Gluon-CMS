/**
 * Helpers for the "Schedule" panel: what its date-and-time inputs start with, and what a
 * "Save and schedule" sends. The inputs are in the editor's local time, the server in ISO.
 */

/** @typedef {'publish' | 'unpublish'} ScheduleAction */

export const SCHEDULE_KEYS = /** @type {const} */ ({ publish: 'publishAt', unpublish: 'unpublishAt' });

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** An ISO date as the value of a datetime-local input. @param {string | null | undefined} iso */
export function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The value of a datetime-local input as ISO. @param {string} input */
function toISO(input) {
  if (!input) return '';
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? input : d.toISOString();
}

/**
 * What is planned for one action in the chosen languages. `at` is null when nothing is planned,
 * or when the languages differ (`mixed`): an input never shows one language's date for all.
 * @param {any[]} entries
 * @param {ScheduleAction} action
 * @param {(string | null)[]} codes  the chosen languages ([null] without localization)
 * @returns {{ at: string | null, mixed: boolean }}
 */
export function planned(entries, action, codes) {
  const dates = codes.map((code) => entries.find((e) => e.action === action && e.locale === code)?.at ?? null);
  const same = dates.every((d) => d === dates[0]);
  return { at: same ? dates[0] : null, mixed: !same };
}

/**
 * The fields to send: a missing one is left as it is, an empty one is cancelled. Only what the
 * editor changed is sent; when nothing was changed, what the inputs show is scheduled again.
 * @param {any[]} entries
 * @param {(string | null)[]} codes
 * @param {{ publish: string | null, unpublish: string | null }} edited  null: not typed in
 * @returns {{ publishAt?: string, unpublishAt?: string }}
 */
export function scheduleFields(entries, codes, edited) {
  /** @type {{ publishAt?: string, unpublishAt?: string }} */
  const out = {};
  const actions = /** @type {ScheduleAction[]} */ (['publish', 'unpublish']);
  for (const action of actions) {
    const value = edited[action];
    if (value !== null && value !== toLocalInput(planned(entries, action, codes).at)) out[SCHEDULE_KEYS[action]] = toISO(value);
  }
  if (Object.keys(out).length) return out;
  for (const action of actions) {
    const { at } = planned(entries, action, codes);
    if (at) out[SCHEDULE_KEYS[action]] = at;
  }
  return out;
}
