<script>
  import { RichText } from 'gluon-cms/components';
  import { entryHref } from '../site.js';

  /** @type {{ block: import('../cms-types').TextBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
</script>

<section class="wrap section">
  <div class="prose"><RichText value={block.content} internalHref={entryHref(locale)} /></div>
</section>

<style>
  .prose {
    max-inline-size: 36rem;
  }
</style>
