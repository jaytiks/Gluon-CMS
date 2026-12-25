<script>
  import { page } from '$app/state';
  import { getAdmin } from '../context.js';
  import { formatDate, t } from '../i18n.js';
  import { historyContext } from '../version-utils.js';

  /** A document's (or global's) saved versions, newest first. */
  let { data } = $props();
  const admin = getAdmin();
  const ctx = $derived(historyContext(admin, data));
  const result = $derived(data.result);

  /** @param {number} n */
  function pageHref(n) {
    const url = new URL(page.url.href);
    if (n === 1) url.searchParams.delete('page');
    else url.searchParams.set('page', String(n));
    return url.pathname + url.search;
  }
</script>

<svelte:head><title>{t('versionHistory')} · {ctx.title} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  <nav class="g-breadcrumb" aria-label="Breadcrumb"><a href={ctx.docHref}>{ctx.title}</a></nav>
  <h1>{t('versionHistory')}</h1>
</div>

{#if result.docs.length === 0}
  <div class="g-card"><p>{t('noVersions')}</p></div>
{:else}
  <div class="g-table-wrap">
    <table class="g-table">
      <caption class="g-visually-hidden">{t('versionsCaption', { x: ctx.title })}</caption>
      <thead>
        <tr>
          <th scope="col">{t('savedAt')}</th>
          <th scope="col">{t('status')}</th>
          <th scope="col">{t('savedBy')}</th>
        </tr>
      </thead>
      <tbody>
        {#each result.docs as v (v.id)}
          <tr>
            <th scope="row"><a href={ctx.versionHref(v.id)}>{formatDate(v.updatedAt, { time: true })}</a></th>
            <td>{ctx.describe(v)}</td>
            <td>{ctx.authorOf(v)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if result.totalPages > 1}
    <nav class="g-pagination" aria-label={t('pagination')}>
      {#if result.hasPrevPage}<a class="g-btn g-btn--small" href={pageHref(result.page - 1)} rel="prev">{t('previous')}</a>{/if}
      <span aria-current="page">{t('pageXofY', { page: result.page, pages: result.totalPages })}</span>
      {#if result.hasNextPage}<a class="g-btn g-btn--small" href={pageHref(result.page + 1)} rel="next">{t('next')}</a>{/if}
    </nav>
  {/if}
{/if}
