<script>
  import InsightCard from '../InsightCard.svelte';
  import { localePath, texts } from '../site.js';

  /**
   * `insights` is added by src/lib/server/content.js.
   * @type {{ block: import('../cms-types').LatestInsightsBlock & { insights?: import('../cms-types').Insight[] }, locale: 'en' | 'ar' }}
   */
  let { block, locale } = $props();
</script>

{#if block.insights?.length}
  <section class="wrap section">
    <div class="head">
      <h2>{block.heading}</h2>
      <a href={localePath(locale, '/insights')}>{texts[locale].allInsights}</a>
    </div>
    <ul class="cards">
      {#each block.insights as insight (insight.id)}<li><InsightCard {insight} {locale} /></li>{/each}
    </ul>
  </section>
{/if}

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0 2rem;
    margin-block-end: 1.5rem;
  }
  h2 {
    margin: 0;
  }
  a {
    font-size: 1.125rem;
  }
</style>
