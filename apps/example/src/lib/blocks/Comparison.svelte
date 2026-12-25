<script>
  import { formatNumber, localePath, minerals, texts } from '../site.js';

  /** @type {{ block: import('../cms-types').ComparisonTableBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
  const t = $derived(texts[locale]);
  const products = $derived(block.products.flatMap((p) => (typeof p === 'object' && p ? [p] : [])));
  const columns = $derived([
    ...block.minerals.map((name) => ({ name, label: minerals[name][locale], of: (/** @type {any} */ p) => p.minerals?.[name] })),
    { name: 'tds', label: t.tds, of: (/** @type {any} */ p) => p.tds }
  ]);
  /** Bars are relative to the largest value in their column. @param {(p: any) => number} of */
  const top = (of) => Math.max(...products.map((p) => of(p) ?? 0), 1);
</script>

{#if products.length}
  <section class="wrap section">
    <h2 id="compare-{block.id}">{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <!-- Focusable, so the keyboard can scroll it on small screens. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="scroll" role="region" aria-labelledby="compare-{block.id}" tabindex="0">
      <table aria-labelledby="compare-{block.id}">
        <thead>
          <tr><th scope="col">{t.water}</th>{#each columns as column (column.name)}<th scope="col">{column.label}</th>{/each}</tr>
        </thead>
        <tbody>
          {#each products as product (product.id)}
            <tr class="tone-{product.colour}">
              <th scope="row"><a href={localePath(locale, `/products/${product.slug}`)}>{product.title}</a></th>
              {#each columns as column (column.name)}
                {@const value = column.of(product)}
                <td>
                  {#if typeof value === 'number'}
                    <span>{formatNumber(locale, value)}</span>
                    <i style:inline-size="{(value / top(column.of)) * 100}%"></i>
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>
{/if}

<style>
  .scroll {
    margin-block-start: 1.5rem;
    overflow-x: auto;
  }
  table {
    inline-size: 100%;
    min-inline-size: 40rem;
    border-collapse: collapse;
    font-variant-numeric: lining-nums tabular-nums;
  }
  th,
  td {
    padding-block: 0.7rem;
    padding-inline-end: 1.75rem;
    text-align: start;
    vertical-align: top;
    border-block-end: 1px solid var(--line);
  }
  thead th {
    font-size: 1rem;
    font-weight: 500;
    color: var(--muted);
    vertical-align: bottom;
    border-block-end: 2px solid var(--ink);
  }
  tbody th {
    font-size: 1.375rem;
    font-weight: 600;
    white-space: nowrap;
  }
  tbody a {
    display: inline-block;
    padding-block: 0.15rem;
    color: var(--tone);
    text-decoration-color: transparent;
  }
  tbody a:hover {
    text-decoration-color: currentColor;
  }
  td {
    inline-size: 17%;
  }
  span {
    font-size: 1.25rem;
    font-weight: 500;
  }
  i {
    display: block;
    min-inline-size: 3px;
    block-size: 0.4rem;
    margin-block-start: 0.15rem;
    background: var(--tone);
  }
</style>
