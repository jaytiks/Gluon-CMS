<script>
  import { goto } from '$app/navigation';
  import ProductCard from '#lib/ProductCard.svelte';
  import Seo from '#lib/Seo.svelte';
  import { favorites } from '#lib/favorites.svelte.js';
  import { localePath, texts } from '#lib/site.js';
  import { refreshSession, session } from '#lib/session.svelte.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  let products = $state(/** @type {any[]} */ ([]));
  let loading = $state(true);
  const shown = $derived(products.filter((product) => favorites.slugs.includes(product.slug)));

  /** @param {string[]} slugs @param {string} locale */
  async function loadProducts(slugs, locale) {
    if (!slugs.length) return [];
    const query = new URLSearchParams({ 'where[slug][in]': slugs.join(','), locale, limit: '100' });
    const response = await fetch(`/api/products?${query}`);
    return response.ok ? (await response.json()).docs : [];
  }

  // Waits for the sign-in lookup, which decides whose favorites these are.
  $effect(() => {
    if (!favorites.ready) return;
    let current = true;
    loadProducts(favorites.slugs, data.locale)
      .catch(() => [])
      .then((docs) => {
        if (!current) return;
        products = docs;
        loading = false;
      });
    return () => (current = false);
  });

  async function signOut() {
    await fetch('/api/customers/logout', { method: 'POST' });
    await refreshSession();
    await goto(localePath(data.locale, '/login'));
  }
</script>

<Seo title={t.account} />

<div class="wrap section">
  <div class="account-head">
    <div>
      <h1>{t.favorites}</h1>
      {#if session.user}<p class="lead">{t.signedInAs} {session.user.name || session.user.email}</p>{/if}
    </div>
    {#if session.user}
      <button class="text-button" onclick={signOut}>{t.signOut}</button>
    {:else}
      <a class="button" href={localePath(data.locale, '/login')}>{t.login}</a>
    {/if}
  </div>

  <section id="favorites" class="favorites-section">
    {#if loading}
      <p>{t.favorites}</p>
    {:else if shown.length}
      <p role="status">{t.favoriteCount(shown.length)}</p>
      <ul class="cards">
        {#each shown as product (product.id)}
          <li><ProductCard {product} locale={data.locale} level={2} /></li>
        {/each}
      </ul>
    {:else}
      <div class="empty">
        <p>{t.noFavorites}</p>
        <a class="button" href={localePath(data.locale, '/products')}>{t.browseProducts}</a>
      </div>
    {/if}
  </section>
</div>

<style>
  .account-head {
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 2rem;
    margin-block-end: 2.5rem;
  }
  .text-button {
    min-block-size: 2.75rem;
    padding-inline: 0.75rem;
    font: inherit;
    color: var(--accent);
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  .favorites-section {
    border-block-start: 1px solid var(--line);
  }
  .favorites-section > p[role='status'] {
    padding-block: 1.25rem 0;
    color: var(--muted);
  }
  .empty {
    display: grid;
    justify-items: start;
    gap: 1rem;
    padding-block: 2.5rem;
  }
  .empty p {
    margin: 0;
  }
</style>
