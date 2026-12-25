<script>
  import ButtonLink from './ButtonLink.svelte';

  /** @type {{ block: import('../cms-types').CallToActionBlock, locale: string }} */
  let { block, locale } = $props();
</script>

<section>
  <div class="wrap section">
    <h2>{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ButtonLink link={block.link} {locale} />
  </div>
</section>

<style>
  section {
    background: var(--tint);
  }
</style>
