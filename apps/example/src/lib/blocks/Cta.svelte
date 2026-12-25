<script>
  import ButtonLink from './ButtonLink.svelte';

  /** @type {{ block: import('../cms-types').CallToActionBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
</script>

<section class="cta contours">
  <div class="wrap section">
    <h2>{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ButtonLink label={block.linkLabel} href={block.linkHref} {locale} />
  </div>
</section>

<style>
  .cta {
    margin-block-start: clamp(1.5rem, 4vw, 3rem);
    color: var(--accent);
    background: #c9e5e7;
  }
  h2 {
    max-inline-size: 16em;
    margin-block-end: 0.75rem;
    color: var(--ink);
  }
  .lead {
    margin: 0;
    color: var(--ink);
  }
</style>
