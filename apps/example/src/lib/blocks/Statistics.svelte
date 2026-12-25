<script>
  import DownloadLink from '../DownloadLink.svelte';

  /** @type {{ block: import('../cms-types').FiguresBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
</script>

<section class="figures contours">
  <div class="wrap section">
    <h2>{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ul>
      {#each block.items ?? [] as item (item.id)}
        <li><strong>{item.value}</strong> <span>{item.label}</span></li>
      {/each}
    </ul>
    <DownloadLink file={block.file} {locale} />
  </div>
</section>

<style>
  .figures {
    color: #fff;
    background: #0f3f49;
  }
  .lead {
    color: #d5e9ea;
  }
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
    gap: 2rem 2.5rem;
    margin: 2.5rem 0 1.5rem;
    padding: 0;
    list-style: none;
  }
  strong {
    display: block;
    margin-block-end: 0.5rem;
    font-size: clamp(3.5rem, 8vw, 5.25rem);
    font-weight: 500;
    line-height: 0.85;
    font-variant-numeric: lining-nums;
  }
  :global([lang='ar']) strong {
    line-height: 1.1;
  }
  span {
    display: block;
    max-inline-size: 18rem;
  }
  .figures :global(a) {
    color: #fff;
  }
  .figures :global(a:focus-visible) {
    outline-color: #fff;
  }
</style>
