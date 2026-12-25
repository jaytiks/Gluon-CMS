<script>
  import InsightCard from './InsightCard.svelte';
  import Seo from './Seo.svelte';
  import { localePath, texts } from './site.js';

  /** @type {{ data: { insights: any[], page: number, totalPages: number, locale: 'en' | 'ar' } }} */
  let { data } = $props();
  const t = $derived(texts[data.locale]);
  /** @param {number} n */
  const href = (n) => localePath(data.locale, n > 1 ? `/insights/page/${n}` : '/insights');
</script>

<Seo title={t.insights} description={t.insightsIntro} />

<div class="wrap section">
  <h1>{t.insights}</h1>
  <p class="lead">{t.insightsIntro}</p>
  {#if data.insights.length}
    <ul class="cards">
      {#each data.insights as insight, i (insight.id)}
        {@const lead = i === 0 && data.page === 1}
        <li class:lead><InsightCard {insight} locale={data.locale} level={2} {lead} /></li>
      {/each}
    </ul>
  {:else}
    <p>{t.noInsights}</p>
  {/if}
  {#if data.totalPages > 1}
    <nav class="pager" aria-label={t.pages}>
      {#if data.page > 1}<a href={href(data.page - 1)} rel="prev">{t.previous}</a>{/if}
      {#if data.page < data.totalPages}<a href={href(data.page + 1)} rel="next">{t.next}</a>{/if}
    </nav>
  {/if}
</div>

<style>
  .cards {
    margin-block-start: 2.5rem;
  }
  li.lead {
    grid-column: 1 / -1;
    max-inline-size: none;
    margin-block-end: 1.5rem;
    font-size: inherit;
    color: inherit;
  }
  .pager {
    display: flex;
    gap: 1.5rem;
    margin-block-start: 3rem;
    font-size: 1.25rem;
  }
</style>
