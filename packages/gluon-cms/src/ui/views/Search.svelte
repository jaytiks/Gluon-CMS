<script>
  import { page } from '$app/state';
  import { getAdmin, findCollection } from '../context.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { adminLang, t } from '../i18n.js';
  import LocaleSwitch from '../LocaleSwitch.svelte';
  import StatusBadge from '../StatusBadge.svelte';

  /** Search over every searchable collection, best match first. The box is in the header. */
  let { data } = $props();
  const admin = getAdmin();
  const result = $derived(data.result);
  const q = $derived(data.query.q);
  const locales = $derived(admin.config.localization?.locales ?? []);
  const localeQuery = $derived(data.locale && data.locale !== admin.config.localization?.defaultLocale ? `?locale=${data.locale}` : '');

  /** @param {string} slug */
  const plural = (slug) => labelText(findCollection(admin.config, slug)?.labels.plural, adminLang, slug);
  /** @param {string} slug */
  const singular = (slug) => labelText(findCollection(admin.config, slug)?.labels.singular, adminLang, slug);

  /**
   * This page with some parameters changed (null removes one). Changing anything but the page
   * goes back to page 1.
   * @param {Record<string, string | null>} changes
   */
  function hrefWith(changes) {
    const url = new URL(page.url.href);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (!('page' in changes)) url.searchParams.delete('page');
    return url.pathname + url.search;
  }
</script>

<!-- Pieces of a title or excerpt are text, never markup. No space between them. -->
{#snippet pieces(/** @type {{ text: string, hit: boolean }[]} */ list)}{#each list as piece, i (i)}{#if piece.hit}<mark>{piece.text}</mark>{:else}{piece.text}{/if}{/each}{/snippet}

<svelte:head><title>{q ? t('searchTitleFor', { q }) : t('search')} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  <h1>{t('search')}</h1>
  {#if locales.length > 1}<LocaleSwitch {locales} current={data.locale} />{/if}
</div>

{#if data.collections.length > 1}
  <nav class="g-search-filters" aria-label={t('filterByCollection')}>
    <ul>
      <li>
        <a class="g-btn g-btn--small" href={hrefWith({ collection: null })} aria-current={data.query.collection ? undefined : 'page'}>{t('allCollections')}</a>
      </li>
      {#each data.collections as slug (slug)}
        <li>
          <a class="g-btn g-btn--small" href={hrefWith({ collection: slug })} aria-current={data.query.collection === slug ? 'page' : undefined}>{plural(slug)}</a>
        </li>
      {/each}
    </ul>
  </nav>
{/if}

<!-- Always there, so a new count is announced. -->
<p role="status" class="g-desc" style="margin-block-end: 0.5rem">
  {#if q && result.totalDocs}{result.totalDocs === 1 ? t('searchCountOne', { q }) : t('searchCount', { n: result.totalDocs, q })}{:else if q}{t('searchNone', { q })}{/if}
</p>

{#if !q}
  <div class="g-card"><p>{t('searchIntro')}</p></div>
{:else if !result.totalDocs}
  <div class="g-card">
    <p>{t('searchTip')}</p>
    {#if data.query.collection}<p><a href={hrefWith({ collection: null })}>{t('searchAllCollections')}</a></p>{/if}
  </div>
{:else if !result.docs.length}
  <!-- A page past the end, from an old link. -->
  <div class="g-card"><p><a href={hrefWith({ page: null })}>{t('searchFirstPage')}</a></p></div>
{:else}
  <ul class="g-results">
    {#each result.docs as hit (`${hit.collection}:${hit.id}`)}
      {@const status = data.statuses[`${hit.collection}:${hit.id}`]}
      <li>
        <h2 dir="auto">
          <a href={adminHref(admin.base, 'collections', hit.collection, hit.id) + localeQuery}>
            {#if hit.titleParts.length}{@render pieces(hit.titleParts)}{:else}{hit.title || t('untitled')}{/if}
          </a>
        </h2>
        <div class="g-result-meta">
          <span class="g-desc">{singular(hit.collection)}</span>
          {#if status}<StatusBadge {status} />{/if}
        </div>
        {#if hit.excerpt.length}<p dir="auto">{@render pieces(hit.excerpt)}</p>{/if}
      </li>
    {/each}
  </ul>
{/if}

{#if result.totalPages > 1 && result.docs.length}
  <div class="g-list-foot">
    <nav class="g-pagination" aria-label={t('pagination')}>
      {#if result.page > 1}
        <a class="g-btn g-btn--small" href={hrefWith({ page: String(result.page - 1) })} rel="prev">{t('previous')}</a>
      {/if}
      <span aria-current="page">{t('pageXofY', { page: result.page, pages: result.totalPages })}</span>
      {#if result.page < result.totalPages}
        <a class="g-btn g-btn--small" href={hrefWith({ page: String(result.page + 1) })} rel="next">{t('next')}</a>
      {/if}
    </nav>
  </div>
{/if}
