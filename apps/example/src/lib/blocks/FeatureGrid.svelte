<script>
  /** @type {{ block: import('../cms-types').FeatureGridBlock }} */
  let { block } = $props();
</script>

<section class="wrap section">
  <h2>{block.heading}</h2>
  <ul>
    {#each block.items ?? [] as item (item.id)}
      <li><h3>{item.title}</h3><p>{item.text}</p></li>
    {/each}
  </ul>
</section>

<style>
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
    gap: 2rem 3rem;
    margin: 2rem 0 0;
    padding: 0;
    list-style: none;
  }
  h3 {
    margin-block: 0 0.5rem;
    font-size: 1.65rem;
    color: var(--accent);
  }
  p {
    margin: 0;
  }
</style>
