<script>
  import { Image, RichText } from 'gluon-cms/components';
  import InsightCard from '#lib/InsightCard.svelte';
  import Seo from '#lib/Seo.svelte';
  import { categories, entryHref, formatDate, texts } from '#lib/site.js';

  let { data } = $props();
  const insight = $derived(data.insight);
  const t = $derived(texts[data.locale]);
  const author = $derived(typeof insight.author === 'object' ? insight.author : null);
  const related = $derived((insight.related ?? []).flatMap((r) => (r && typeof r === 'object' ? [r] : [])));
</script>

<Seo title={insight.title} description={insight.excerpt} type="article" image={insight.coverImage} />

<article>
  <header class="wrap">
    <p class="meta">
      <span>{categories[insight.category]?.[data.locale] ?? insight.category}</span>
      {#if insight.publishedAt}<time datetime={insight.publishedAt}>{formatDate(data.locale, insight.publishedAt)}</time>{/if}
      {#if insight.readingMinutes}<span>{t.minutes(insight.readingMinutes)}</span>{/if}
    </p>
    <h1>{insight.title}</h1>
    <p class="lead">{insight.excerpt}</p>
  </header>
  {#if insight.coverImage}
    <div class="wrap picture"><Image media={insight.coverImage} class="cover" loading="eager" sizes="(min-width: 80rem) 80rem, 100vw" /></div>
  {/if}
  <div class="wrap narrow prose"><RichText value={insight.body} internalHref={entryHref(data.locale)} /></div>
  {#if author}
    <footer class="wrap narrow">
      <p><strong>{t.by} <bdi>{author.name}</bdi></strong>, {author.role}</p>
      {#if author.bio}<p>{author.bio}</p>{/if}
    </footer>
  {/if}
</article>

{#if related.length}
  <section class="wrap section">
    <h2>{t.readNext}</h2>
    <ul class="cards">
      {#each related as item (item.id)}<li><InsightCard insight={item} locale={data.locale} /></li>{/each}
    </ul>
  </section>
{/if}

<style>
  article {
    padding-block: clamp(2.5rem, 6vw, 4.5rem) 2rem;
  }
  header h1 {
    max-inline-size: 13em;
    font-size: clamp(2.75rem, 8vw, 5.75rem);
    line-height: 0.92;
  }
  :global([lang='ar']) header h1 {
    line-height: 1.15;
  }
  .picture {
    margin-block: 1rem 3rem;
  }
  /* Cropped in CSS around the focal point chosen in the media library. */
  .picture :global(img) {
    display: block;
    max-block-size: 34rem;
    aspect-ratio: 2 / 1;
    object-fit: cover;
  }
  footer {
    margin-block-start: 3rem;
    padding-block-start: 1.25rem;
    border-block-start: 2px solid var(--ink);
  }
  footer p {
    margin: 0 0 0.35rem;
  }
  .cards {
    grid-template-columns: repeat(auto-fill, minmax(min(17rem, 100%), 1fr));
  }
</style>
