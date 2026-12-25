<script>
  import ProductList from '#lib/ProductList.svelte';

  let { data } = $props();
</script>

<ProductList {data} />
