<script>
  import { RichText } from 'gluon-cms/components';
  import { entryHref } from '../site.js';

  /** @type {{ block: import('../cms-types').QuestionsAndAnswersBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
</script>

<section class="wrap section">
  <h2>{block.heading}</h2>
  <div class="list">
    {#each block.items ?? [] as item (item.id)}
      <details>
        <summary>{item.question}</summary>
        <div class="prose"><RichText value={item.answer} internalHref={entryHref(locale)} /></div>
      </details>
    {/each}
  </div>
</section>

<style>
  section {
    display: grid;
    gap: 1rem 3.5rem;
    padding-block: clamp(1.5rem, 4vw, 3rem);
  }
  details {
    border-block-end: 1px solid var(--line);
  }
  summary {
    padding-block: 0.9rem;
    font-size: 1.375rem;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
  }
  summary::marker {
    color: var(--accent);
  }
  summary:hover {
    color: var(--accent);
  }
  .prose {
    max-inline-size: 36rem;
    padding-block-end: 1.25rem;
  }
  .prose :global(p) {
    margin: 0;
  }
  @media (min-width: 52rem) {
    section {
      grid-template-columns: 4fr 8fr;
    }
  }
</style>
