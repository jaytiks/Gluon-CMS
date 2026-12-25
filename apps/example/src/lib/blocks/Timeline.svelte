<script>
  /** @type {{ block: import('../cms-types').TimelineBlock }} */
  let { block } = $props();
  const strata = $derived(block.look === 'strata');
</script>

{#if strata}
  <!-- The steps are layers of rock, each darker than the last, with one thread of water through them. -->
  <section class="strata">
    <div class="wrap intro">
      <h2>{block.heading}</h2>
      {#if block.text}<p class="lead">{block.text}</p>{/if}
    </div>
    <ol>
      {#each block.steps ?? [] as step (step.id)}
        <li>
          <svg viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true"><path d="M0 40V22C90 4 170 30 290 20S470 2 610 14s210 20 330 4 170 2 260-8V40Z" /></svg>
          <div class="wrap layer">
            <span class="marker">{step.marker}</span>
            <div><h3>{step.title}</h3><p>{step.text}</p></div>
          </div>
        </li>
      {/each}
    </ol>
  </section>
{:else}
  <section class="wrap section dates">
    <h2>{block.heading}</h2>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ol>
      {#each block.steps ?? [] as step (step.id)}
        <li><span class="marker">{step.marker}</span><div><h3>{step.title}</h3><p>{step.text}</p></div></li>
      {/each}
    </ol>
  </section>
{/if}

<style>
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  h3 {
    margin: 0 0 0.35rem;
    font-size: 1.65rem;
  }
  p {
    margin: 0;
  }
  .strata {
    background: #cfe2e0;
  }
  .intro {
    padding-block: clamp(2.5rem, 7vw, 5rem) 3rem;
  }
  .strata li {
    --rock: #3c6b4c;
    --thread: #9fe6ef;
    position: relative;
    color: #fff;
    background: var(--rock);
  }
  .strata li:nth-child(2) {
    --rock: #dcb97e;
    --thread: #2d93a5;
    color: var(--ink);
  }
  .strata li:nth-child(3) {
    --rock: #b98b57;
    --thread: #cdf4f7;
    color: #1b1206;
  }
  .strata li:nth-child(4) {
    --rock: #55635f;
  }
  .strata li:nth-child(n + 5) {
    --rock: #1b3a40;
  }
  svg {
    position: absolute;
    inset-block-end: calc(100% - 1px);
    inline-size: 100%;
    block-size: clamp(1rem, 3vw, 2.25rem);
    fill: var(--rock);
  }
  .strata li:nth-child(even) svg {
    transform: scaleX(-1);
  }
  .layer {
    position: relative;
    display: grid;
    gap: 0.25rem 3rem;
    padding-block: clamp(1.75rem, 4vw, 3rem) clamp(3rem, 6vw, 4.75rem);
    padding-inline-start: 1.75rem;
  }
  .layer::before {
    content: '';
    position: absolute;
    z-index: 1;
    inset-block: calc(-1 * clamp(1rem, 3vw, 2.25rem)) 0;
    inset-inline-start: 0;
    inline-size: 4px;
    background: var(--thread);
  }
  .strata li:first-child .layer::before {
    border-start-start-radius: 4px;
    border-start-end-radius: 4px;
  }
  .strata li:last-child .layer::before {
    inset-block-end: clamp(2rem, 5vw, 4rem);
  }
  .strata li:last-child .layer::after {
    content: '';
    position: absolute;
    inset-block-end: clamp(1.2rem, 4.2vw, 3.2rem);
    inset-inline-start: calc(2px - 0.6rem);
    inline-size: 1.2rem;
    block-size: 1.2rem;
    background: var(--thread);
    border-radius: 50%;
  }
  .layer > div {
    max-inline-size: 27rem;
  }
  .strata .marker {
    font-size: clamp(2.75rem, 8vw, 5.5rem);
    font-weight: 500;
    line-height: 0.85;
    font-variant-numeric: lining-nums;
  }
  :global([lang='ar']) .strata .marker {
    line-height: 1.1;
  }
  @media (min-width: 48rem) {
    .layer {
      grid-template-columns: 15rem 1fr;
    }
  }
  .dates ol {
    margin-block-start: 2rem;
  }
  .dates li {
    display: grid;
    gap: 0.25rem 2rem;
    padding-block: 1.25rem;
    border-block-start: 1px solid var(--line);
  }
  .dates .marker {
    font-size: 1.65rem;
    font-weight: 600;
    line-height: 1.1;
    color: var(--accent);
  }
  .dates li > div {
    max-inline-size: 34rem;
  }
  @media (min-width: 48rem) {
    .dates li {
      grid-template-columns: 9rem 1fr;
    }
  }
</style>
