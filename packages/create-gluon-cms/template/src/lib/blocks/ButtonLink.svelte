<script>
  import { linkHref } from '../site.js';

  /** @type {{ link: any, locale: string }} */
  let { link, locale } = $props();
  const href = $derived(linkHref(locale, link));
</script>

{#if link?.label && href}<p><a class="button" {href}>{link.label}</a></p>{/if}
