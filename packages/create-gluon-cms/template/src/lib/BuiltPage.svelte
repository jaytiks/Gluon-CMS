<script>
  import Blocks from './blocks/Blocks.svelte';
  import Seo from './Seo.svelte';

  /** An entry of `pages`. @type {{ page: any, locale: string }} */
  let { page, locale } = $props();
  const picture = $derived(page.layout?.find((/** @type {any} */ block) => block.image)?.image);
</script>

<Seo title={page.seo?.title || page.title} description={page.seo?.description} image={picture} />
<Blocks blocks={page.layout} title={page.title} {locale} />
