<script>
  import { Image, RichText } from 'gluon-cms/components';
  import ButtonLink from './ButtonLink.svelte';
  import { entryHref } from '../site.js';

  /** @type {{ block: import('../cms-types').PictureWithTextBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
</script>

<section class="wrap section" class:start={block.side === 'start'}>
  <div class="copy">
    <h2>{block.heading}</h2>
    <div class="prose"><RichText value={block.text} internalHref={entryHref(locale)} /></div>
    <ButtonLink label={block.linkLabel} href={block.linkHref} {locale} />
  </div>
  <Image media={block.image} class="cover" sizes="(min-width: 60rem) 45rem, 100vw" />
</section>

<style>
  section {
    display: grid;
    gap: 2rem;
    align-items: center;
  }
  @media (min-width: 60rem) {
    section {
      grid-template-columns: 5fr 7fr;
      gap: 3.5rem;
    }
    .start {
      grid-template-columns: 7fr 5fr;
    }
    .start .copy {
      order: 2;
    }
  }
</style>
