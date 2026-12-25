/**
 * Shared admin UI state that survives navigation: status messages shown after an action
 * ("Saved.", "Insight created.").
 */

import { tm } from './i18n.js';

let nextId = 1;

export const status = $state({
  /** @type {{ id: number, text: string, tone: 'success' | 'error' | 'info' }[]} */
  messages: []
});

/**
 * Show a short message in the status area (announced by screen readers).
 * @param {string} text
 * @param {'success' | 'error' | 'info'} [tone]
 */
export function notify(text, tone = 'success') {
  const id = nextId++;
  // Messages from the server arrive in English; shown in the interface language.
  status.messages = [...status.messages.slice(-2), { id, text: tm(text), tone }];
  if (tone !== 'error') setTimeout(() => dismiss(id), 6000);
}

/** @param {number} id */
export function dismiss(id) {
  status.messages = status.messages.filter((m) => m.id !== id);
}

/**
 * A stable element id from a field path ("items.0.title" → "g-items-0-title").
 * @param {string} path
 */
export function fieldId(path) {
  return `g-${path.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}
