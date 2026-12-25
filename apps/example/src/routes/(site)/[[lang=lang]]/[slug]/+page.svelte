<script>
  import Blocks from '#lib/blocks/Blocks.svelte';
  import Seo from '#lib/Seo.svelte';

  let { data } = $props();
</script>

<Seo title={data.page.seo?.title ?? data.page.title} description={data.page.seo?.description} image={data.page.layout?.find((/** @type {any} */ b) => b.blockType === 'hero')?.image} />
<Blocks blocks={data.page.layout} title={data.page.title} locale={data.locale} />
