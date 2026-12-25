<script>
  import { Image } from 'gluon-cms/components';
  import { formatNumber, localePath, ranges, texts } from './site.js';
  import FavoriteButton from './FavoriteButton.svelte';

  /** @type {{ product: import('./cms-types').Product, locale: 'en' | 'ar', level?: 2 | 3 }} */
  let { product, locale, level = 3 } = $props();
  const t = $derived(texts[locale]);
</script>

<article class="card tone-{product.colour}">
  <FavoriteButton slug={product.slug} {locale} />
  <div class="stage contours">
    {#if product.image}<Image media={product.image} size="portrait" alt="" />{/if}
  </div>
  <p class="meta">
    <span>{ranges[product.range]?.[locale]}</span>
    {#if typeof product.tds === 'number'}<span>{formatNumber(locale, product.tds)} {t.amount}</span>{/if}
  </p>
  <svelte:element this={`h${level}`}><a href={localePath(locale, `/products/${product.slug}`)}>{product.title}</a></svelte:element>
  <p class="summary">{product.summary}</p>
</article>

<style>
  .stage {
    margin-block-end: 0.9rem;
    overflow: hidden;
    color: var(--tone);
    background: var(--tone-soft);
    border-radius: var(--radius);
  }
  .stage :global(img) {
    display: block;
    inline-size: 100%;
    block-size: auto;
    transition: transform 0.4s ease;
  }
  .card:hover .stage :global(img) {
    transform: translateY(-1.5%) scale(1.03);
  }
  @media (prefers-reduced-motion: reduce) {
    .stage :global(img) {
      transition: none;
    }
  }
  .meta {
    justify-content: space-between;
    margin-block-end: 0.35rem;
  }
  :is(h2, h3) {
    margin: 0 0 0.35rem;
    font-size: 1.9rem;
    color: var(--tone);
  }
  .summary {
    margin: 0;
  }
</style>
