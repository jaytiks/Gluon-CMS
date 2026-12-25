import { loadFavorites } from './favorites.svelte.js';

/** The signed-in customer. Pages are prerendered, so this is looked up in the browser. */
export const session = $state({ user: /** @type {{ name?: string, email: string } | null} */ (null), ready: false });

export async function refreshSession() {
  try {
    const response = await fetch('/api/customers/me');
    const { user } = response.ok ? await response.json() : { user: null };
    session.user = user ? { name: user.name, email: user.email } : null;
  } catch {
    session.user = null;
  }
  await loadFavorites(Boolean(session.user));
  session.ready = true;
}
