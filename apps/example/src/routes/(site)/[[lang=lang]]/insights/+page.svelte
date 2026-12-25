<script>
  import InsightList from '#lib/InsightList.svelte';

  let { data } = $props();
</script>

<InsightList {data} />
