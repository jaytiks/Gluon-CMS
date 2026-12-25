<script>
  import { Image } from 'gluon-cms/components';
  import ButtonLink from './ButtonLink.svelte';

  /** @type {{ block: import('../cms-types').HeroBlock, locale: string, first?: boolean }} */
  let { block, locale, first = false } = $props();
</script>

<section class={['wrap section', block.image && 'pictured']}>
  <div>
    <svelte:element this={first ? 'h1' : 'h2'}>{block.heading}</svelte:element>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ButtonLink link={block.link} {locale} />
  </div>
  {#if block.image}
    <Image media={block.image} class="cover" sizes="(min-width: 56rem) 35rem, 100vw" loading={first ? 'eager' : 'lazy'} fetchpriority={first ? 'high' : 'auto'} />
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 2.5rem;
    align-items: center;
  }
  @media (min-width: 56rem) {
    .pictured {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
