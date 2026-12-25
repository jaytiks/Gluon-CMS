<script>
  import { localePath } from '../site.js';

  /** @type {{ label?: string | null, href?: string | null, locale: 'en' | 'ar' }} */
  let { label, href, locale } = $props();
</script>

{#if label && href}<p class="action"><a class="button" href={localePath(locale, href)}>{label}</a></p>{/if}

<style>
  .action {
    margin-block: 1.5rem 0;
  }
</style>
