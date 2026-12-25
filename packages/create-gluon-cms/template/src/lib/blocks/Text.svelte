<script>
  import { RichText } from 'gluon-cms/components';
  import { entryHref } from '../site.js';

  /** @type {{ block: import('../cms-types').TextBlock, locale: string }} */
  let { block, locale } = $props();
</script>

<section class="wrap section">
  <div class="prose"><RichText value={block.content} internalHref={entryHref(locale)} /></div>
</section>
