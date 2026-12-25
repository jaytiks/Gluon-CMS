<script>
  import { Image } from 'gluon-cms/components';
  import { categories, formatDate, localePath, texts } from './site.js';

  /** @type {{ insight: import('./cms-types').Insight, locale: 'en' | 'ar', level?: 2 | 3, lead?: boolean }} `lead`: the large one that opens a list */
  let { insight, locale, level = 3, lead = false } = $props();
</script>

<article class="card" class:lead-story={lead}>
  {#if insight.coverImage}
    {#if lead}<Image media={insight.coverImage} alt="" loading="eager" sizes="(min-width: 60rem) 50rem, 100vw" />
    {:else}<Image media={insight.coverImage} size="card" alt="" />{/if}
  {/if}
  <div>
    <p class="meta">
      <span>{categories[insight.category]?.[locale]}</span>
      <time datetime={insight.publishedAt}>{formatDate(locale, insight.publishedAt)}</time>
      {#if insight.readingMinutes}<span>{texts[locale].minutes(insight.readingMinutes)}</span>{/if}
    </p>
    <svelte:element this={`h${level}`}><a href={localePath(locale, `/insights/${insight.slug}`)}>{insight.title}</a></svelte:element>
    <p class="excerpt">{insight.excerpt}</p>
  </div>
</article>

<style>
  article > :global(img) {
    display: block;
    inline-size: 100%;
    block-size: auto;
    margin-block-end: 0.9rem;
    aspect-ratio: 4 / 3;
    object-fit: cover;
    border-radius: var(--radius);
  }
  .meta {
    margin-block-end: 0.35rem;
  }
  :is(h2, h3) {
    margin: 0 0 0.35rem;
    font-size: 1.65rem;
    line-height: 1.05;
  }
  :global([lang='ar']) :is(h2, h3) {
    line-height: 1.25;
  }
  .excerpt {
    margin: 0;
  }
  @media (min-width: 60rem) {
    .lead-story {
      display: grid;
      grid-template-columns: 7fr 5fr;
      gap: 2.5rem;
      align-items: end;
    }
    .lead-story > :global(img) {
      margin: 0;
      aspect-ratio: 3 / 2;
    }
    .lead-story :is(h2, h3) {
      font-size: 3.25rem;
    }
    .lead-story .excerpt {
      font-size: 1.3125rem;
    }
  }
</style>
