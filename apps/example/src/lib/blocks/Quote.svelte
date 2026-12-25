<script>
  /** @type {{ block: import('../cms-types').QuoteBlock }} */
  let { block } = $props();
</script>

<section class="wrap section">
  <figure>
    <blockquote>{block.text}</blockquote>
    <figcaption><strong>{block.name}</strong>{#if block.role}<span>{block.role}</span>{/if}</figcaption>
  </figure>
</section>

<style>
  figure {
    max-inline-size: 50rem;
    margin: 0;
  }
  blockquote {
    margin: 0 0 1.25rem;
    font-size: clamp(1.9rem, 5vw, 3.4rem);
    font-weight: 500;
    line-height: 1.05;
    text-wrap: pretty;
  }
  :global([lang='ar']) blockquote {
    line-height: 1.3;
  }
  figcaption span {
    display: block;
    color: var(--muted);
  }
</style>
