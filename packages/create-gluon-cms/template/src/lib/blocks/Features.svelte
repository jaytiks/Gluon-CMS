<script>
  /** @type {{ block: import('../cms-types').FeatureListBlock }} */
  let { block } = $props();
</script>

<section class="wrap section">
  <h2>{block.heading}</h2>
  <ul>
    {#each block.items ?? [] as item (item.id)}
      <li>
        <h3>{item.title}</h3>
        <p>{item.text}</p>
      </li>
    {/each}
  </ul>
</section>

<style>
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr));
    gap: 2rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  p {
    margin: 0;
    color: var(--muted);
  }
</style>
