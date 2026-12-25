<script>
  import { Image, RichText } from 'gluon-cms/components';
  import { entryHref } from '../site.js';
  import ButtonLink from './ButtonLink.svelte';

  /** @type {{ block: import('../cms-types').PictureWithTextBlock, locale: string }} */
  let { block, locale } = $props();
</script>

<section class={['wrap section', block.side === 'start' && 'start']}>
  <div class="copy">
    <h2>{block.heading}</h2>
    <RichText value={block.text} internalHref={entryHref(locale)} />
    <ButtonLink link={block.link} {locale} />
  </div>
  <Image media={block.image} class="cover" sizes="(min-width: 56rem) 35rem, 100vw" />
</section>

<style>
  section {
    display: grid;
    gap: 2.5rem;
    align-items: center;
  }
  @media (min-width: 56rem) {
    section {
      grid-template-columns: 1fr 1fr;
    }
    .start .copy {
      order: 2;
    }
  }
</style>
