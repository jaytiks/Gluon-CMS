/**
 * The visitor's saved products (slugs), shared by every heart and the account page: in the
 * account when signed in, otherwise in this browser.
 */
export const favorites = $state({ slugs: /** @type {string[]} */ ([]), ready: false });

const KEY = 'gluon-favorite-products';
let signedIn = false;

/** @returns {string[]} */
function readLocal() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((slug) => typeof slug === 'string') : [];
  } catch {
    return [];
  }
}

/** @param {{ add?: string[], remove?: string[] }} change @returns {Promise<string[] | null>} the new list, or null when it failed */
async function send(change) {
  try {
    const response = await fetch('/favorites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change)
    });
    return response.ok ? (await response.json()).slugs : null;
  } catch {
    return null;
  }
}

/** Load the list once it is known who is signed in. Products saved before signing in move to the account. @param {boolean} hasAccount */
export async function loadFavorites(hasAccount) {
  signedIn = hasAccount;
  const local = readLocal();
  if (!hasAccount) favorites.slugs = local;
  else {
    const slugs = await send({ add: local });
    if (slugs) {
      localStorage.removeItem(KEY);
      favorites.slugs = slugs;
    }
  }
  favorites.ready = true;
}

/** @param {string} slug */
export async function toggleFavorite(slug) {
  const saved = favorites.slugs.includes(slug);
  if (signedIn) {
    const slugs = await send(saved ? { remove: [slug] } : { add: [slug] });
    if (slugs) favorites.slugs = slugs;
    return;
  }
  const local = readLocal().filter((item) => item !== slug);
  favorites.slugs = saved ? local : [...local, slug];
  localStorage.setItem(KEY, JSON.stringify(favorites.slugs));
}
