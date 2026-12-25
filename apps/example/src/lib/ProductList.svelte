<script>
  import { untrack } from 'svelte';
  import { afterNavigate, goto } from '$app/navigation';
  import ProductCard from './ProductCard.svelte';
  import Seo from './Seo.svelte';
  import { localePath, productFilters, ranges, sorts, texts } from './site.js';

  /** @type {{ data: { products: any[], locale: 'en' | 'ar', filters?: ReturnType<typeof productFilters> } }} */
  let { data } = $props();
  const t = $derived(texts[data.locale]);
  const base = $derived(localePath(data.locale, '/products'));

  const initial = untrack(() => data.filters ?? productFilters(new URLSearchParams()));
  let range = $state(initial.range);
  let sort = $state(initial.sort);
  let lowSodium = $state(initial.lowSodium);

  // Filters live in the address, so a filtered list can be shared and menu links clear them.
  afterNavigate(() => {
    ({ range, sort, lowSodium } = productFilters(new URLSearchParams(location.search)));
  });

  function remember() {
    const params = new URLSearchParams();
    if (range) params.set('range', range);
    if (sort !== 'name') params.set('sort', sort);
    if (lowSodium) params.set('lowSodium', '1');
    const query = params.toString();
    goto(base + (query ? `?${query}` : ''), { replace: true, reset: false });
  }

  /** @param {any} product @param {string} path */
  const valueAt = (product, path) => path.split('.').reduce((value, key) => value?.[key], product);

  const products = $derived.by(() => {
    const field = sorts[sort].sort;
    const descending = field.startsWith('-');
    const path = descending ? field.slice(1) : field;
    return data.products
      .filter((/** @type {any} */ p) => (!range || p.range === range) && (!lowSodium || (p.minerals?.sodium ?? Infinity) <= 20))
      .toSorted((/** @type {any} */ a, /** @type {any} */ b) => {
        const x = valueAt(a, path);
        const y = valueAt(b, path);
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        const order = typeof x === 'number' ? x - Number(y) : String(x).localeCompare(String(y), data.locale);
        return descending ? -order : order;
      });
  });
</script>

<Seo title={t.products} description={t.productsIntro} path="/products" />

<div class="wrap section">
  <h1>{t.products}</h1>
  <p class="lead">{t.productsIntro}</p>

  <!-- Without JavaScript the form is sent to a page that the server filters. -->
  <form class="filters" action="{base}/filter" onsubmit={(e) => e.preventDefault()} onchange={remember}>
    <label>
      <span>{t.range}</span>
      <select name="range" bind:value={range}>
        <option value="">{t.allRanges}</option>
        {#each Object.entries(ranges) as [value, label] (value)}<option {value}>{label[data.locale]}</option>{/each}
      </select>
    </label>
    <label>
      <span>{t.sort}</span>
      <select name="sort" bind:value={sort}>
        {#each Object.entries(sorts) as [value, label] (value)}<option {value}>{label[data.locale]}</option>{/each}
      </select>
    </label>
    <label class="check">
      <input type="checkbox" name="lowSodium" value="1" bind:checked={lowSodium} />
      <span>{t.lowSodium}</span>
    </label>
    <noscript><button class="button">{t.apply}</button></noscript>
  </form>

  <p role="status">{products.length ? t.count(products.length) : t.noProducts}</p>
  {#if products.length}
    <ul class="cards waters">
      {#each products as product (product.id)}
        <li><ProductCard {product} locale={data.locale} level={2} /></li>
      {/each}
    </ul>
  {:else}
    <p><a href={localePath(data.locale, '/products')}>{t.clear}</a></p>
  {/if}
</div>

<style>
  .cards {
    margin-block-start: 1.5rem;
  }
  @media (min-width: 60rem) {
    .cards {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem 1.5rem;
    align-items: end;
    padding-block: 1.25rem;
    border-block: 1px solid var(--line);
  }
  label:not(.check) {
    display: grid;
    gap: 0.35rem;
    font-size: 1rem;
  }
  .check {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    min-block-size: 2.75rem;
  }
  .check input {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    accent-color: var(--accent);
  }
  select {
    min-block-size: 2.75rem;
    padding-inline: 0.75rem;
    font: inherit;
    color: inherit;
    background: var(--surface);
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
</style>
