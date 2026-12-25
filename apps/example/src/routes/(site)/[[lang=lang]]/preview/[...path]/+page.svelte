<script>
  import Page from '../../[slug]/+page.svelte';
  import Insight from '../../insights/[slug]/+page.svelte';

  /** @type {{ data: any }} */
  let { data } = $props();
</script>

{#if data.insight}<Insight {data} />{:else}<Page {data} />{/if}
