<script>
  import BuiltPage from '#lib/BuiltPage.svelte';
  let { data } = $props();
</script>

<BuiltPage page={data.page} locale={data.locale} />
