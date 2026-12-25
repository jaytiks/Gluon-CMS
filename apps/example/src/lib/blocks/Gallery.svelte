<script>
  import { Image } from 'gluon-cms/components';

  /** @type {{ block: import('../cms-types').GalleryBlock }} */
  let { block } = $props();
  const images = $derived(block.images.flatMap((image) => (typeof image === 'object' && image ? [image] : [])));
</script>

<section class="wrap section">
  <h2>{block.heading}</h2>
  <ul>
    {#each images as image (image.id)}<li><Image media={image} sizes="(min-width: 48rem) 40rem, 100vw" /></li>{/each}
  </ul>
</section>

<style>
  ul {
    display: grid;
    gap: 0.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li :global(img) {
    display: block;
    inline-size: 100%;
    block-size: 100%;
    aspect-ratio: 3 / 2;
    object-fit: cover;
    border-radius: var(--radius);
  }
  @media (min-width: 48rem) {
    ul {
      grid-template-columns: repeat(6, 1fr);
    }
    li {
      grid-column: span 2;
    }
    /* The first two share a row; the rest follow in threes. */
    li:nth-child(1) {
      grid-column: span 4;
    }
    li:nth-child(1) :global(img),
    li:nth-child(2) :global(img) {
      aspect-ratio: auto;
      min-block-size: 22rem;
      max-block-size: 26rem;
    }
  }
</style>
