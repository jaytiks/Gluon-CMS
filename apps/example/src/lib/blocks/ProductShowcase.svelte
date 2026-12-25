<script>
  import ProductCard from '../ProductCard.svelte';

  /** @type {{ block: import('../cms-types').ProductsBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
  // Entries the visitor may not read stay ids; leave those out.
  const products = $derived(block.products.flatMap((p) => (typeof p === 'object' && p ? [p] : [])));
</script>

{#if products.length}
  <section class="wrap section">
    <h2>{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ul class="cards waters">
      {#each products as product (product.id)}<li><ProductCard {product} {locale} /></li>{/each}
    </ul>
  </section>
{/if}

<style>
  .cards {
    margin-block-start: 2rem;
  }
</style>
