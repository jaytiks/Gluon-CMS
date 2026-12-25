<script>
  import { favorites, toggleFavorite } from './favorites.svelte.js';
  import { texts } from './site.js';

  /** @type {{ slug: string, locale: 'en' | 'ar' }} */
  let { slug, locale } = $props();
  const t = $derived(texts[locale]);
  const saved = $derived(favorites.slugs.includes(slug));
</script>

<button
  type="button"
  class="favorite"
  class:saved
  aria-pressed={saved}
  aria-label={saved ? t.unfavorite : t.favorite}
  onclick={() => toggleFavorite(slug)}
>
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 21s-7.5-4.7-9.4-9.1C.9 8.1 2.8 4.5 6.6 4.5c2.2 0 4.1 1.3 5.4 3.1 1.3-1.8 3.2-3.1 5.4-3.1 3.8 0 5.7 3.6 4 7.4C19.5 16.3 12 21 12 21Z" />
  </svg>
</button>

<style>
  .favorite {
    position: absolute;
    z-index: 3;
    inset-block-start: 0.75rem;
    inset-inline-end: 0.75rem;
    display: grid;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    place-items: center;
    padding: 0;
    color: var(--ink);
    background: rgb(255 255 255 / 94%);
    border: 1px solid var(--line);
    border-radius: 50%;
    box-shadow: 0 4px 14px rgb(18 51 47 / 14%);
    cursor: pointer;
  }
  svg {
    inline-size: 1.25rem;
    fill: transparent;
    stroke: currentColor;
    stroke-width: 1.8;
  }
  .saved {
    color: #fff;
    background: var(--accent);
  }
  .saved svg {
    fill: currentColor;
  }
</style>
