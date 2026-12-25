<script>
  import { tick, untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import { goto, refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import { getAdmin, findCollection } from '../context.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { adminLang, formatDate, t } from '../i18n.js';
  import { dataFieldsOf } from '../form-utils.js';
  import { notify } from '../state.svelte.js';
  import LocaleSwitch from '../LocaleSwitch.svelte';
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import Icon from '../Icon.svelte';
  import StatusBadge from '../StatusBadge.svelte';

  /** A collection's trash: restore documents, or delete them permanently. */
  let { data } = $props();
  const admin = getAdmin();
  const collection = $derived(findCollection(admin.config, data.collection));
  const plural = $derived(labelText(collection.labels.plural, adminLang, collection.slug));
  const titleField = $derived(collection.admin.useAsTitle);
  const titleLabel = $derived(
    titleField === 'id' ? t('id') : labelText(dataFieldsOf(collection.fields).find((f) => f.name === titleField)?.label, adminLang, titleField)
  );
  const result = $derived(data.result);
  const locales = $derived(admin.config.localization?.locales ?? []);
  const localeQuery = $derived(data.locale && data.locale !== admin.config.localization?.defaultLocale ? `?locale=${data.locale}` : '');
  const drafts = $derived(Boolean(collection.versions?.drafts));
  const retention = $derived(collection.trash?.retentionDays ?? 0);
  const from = $derived(result && result.totalDocs ? (result.page - 1) * result.limit + 1 : 0);
  const to = $derived(result ? Math.min(result.page * result.limit, result.totalDocs) : 0);

  /** @type {HTMLHeadingElement | undefined} */
  let heading = $state();
  let deleteOpen = $state(false);
  /** The row whose permanent delete is being confirmed. */
  let pending = $state(/** @type {{ id: string, title: string, index: number } | null} */ (null));
  /** The document being restored: a second click does nothing meanwhile. */
  let restoring = $state(/** @type {string | null} */ (null));
  let q = $state(untrack(() => data.query.q));

  /** @param {any} doc */
  const titleOf = (doc) => {
    const v = titleField === 'id' ? doc.id : doc[titleField];
    return v === null || v === undefined || v === '' ? t('untitled') : String(v);
  };

  /**
   * A URL for this page with some parameters changed (null removes one). Changing anything but
   * the page goes back to page 1.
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

  /** @param {SubmitEvent} e */
  function search(e) {
    e.preventDefault();
    goto(hrefWith({ q: q.trim() || null }), { reset: false });
  }

  /**
   * After an action: say what happened, reload the list (also when it failed, as someone else
   * may have restored or deleted the document) and move focus to the row now in that place.
   * @param {any} outcome  the action result
   * @param {string} done  message on success
   * @param {number} index  the row acted on
   * @param {'restore' | 'delete'} kind
   */
  async function after(outcome, done, index, kind) {
    if (outcome.type === 'redirect') {
      await goto(outcome.location);
      return;
    }
    if (outcome.type === 'success') notify(done);
    else notify(outcome.data?.message ?? t('genericError'), 'error');
    await refreshAll();
    // The last row of the last page is gone: go back a page.
    if (data.result && data.result.page > 1 && data.result.docs.length === 0) {
      const previous = Math.max(1, Math.min(data.result.page - 1, data.result.totalPages));
      await goto(hrefWith({ page: String(previous) }), { reset: false });
    }
    await tick();
    const docs = data.result?.docs ?? [];
    const next = docs[Math.min(index, docs.length - 1)];
    const button = next ? document.getElementById(`g-trash-${kind}-${next.id}`) : null;
    (button ?? heading)?.focus();
  }
</script>

<svelte:head><title>{t('trashTitle', { x: plural })} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  <nav class="g-breadcrumb" aria-label="Breadcrumb">
    <a href={adminHref(admin.base, 'collections', collection.slug) + localeQuery}>{t('backToX', { x: plural.toLowerCase() })}</a>
  </nav>
  <h1 bind:this={heading} tabindex="-1">{t('trashTitle', { x: plural })}</h1>
  {#if locales.length > 1}<LocaleSwitch {locales} current={data.locale} />{/if}
</div>
{#if retention || drafts}
  <p class="g-desc" style="margin-block-end: 1rem">
    {#if retention}{retention === 1 ? t('trashRetentionOne') : t('trashRetention', { n: retention })}{/if}
    {#if drafts}{t('trashDraftsNote')}{/if}
  </p>
{/if}

{#if collection.search || collection.admin.listSearchableFields.length}
  <div class="g-toolbar">
    <form class="g-search" role="search" method="GET" onsubmit={search}>
      {#each [...page.url.searchParams] as [k, v] (k + v)}
        {#if k !== 'q' && k !== 'page'}<input type="hidden" name={k} value={v} />{/if}
      {/each}
      <div class="g-field">
        <label class="g-label" for="g-trash-search">{t('searchX', { x: plural.toLowerCase() })}</label>
        <input class="g-input" id="g-trash-search" type="search" name="q" bind:value={q} />
      </div>
      <button class="g-btn" type="submit"><Icon name="search" />{t('search')}</button>
    </form>
  </div>
{/if}

{#if data.error}
  <div class="g-alert g-alert--error" role="alert">{t('filterError', { message: data.error })}</div>
{:else if result}
  <p role="status" class="g-desc" style="margin-block-end: 0.5rem">
    {#if result.totalDocs}{t('showingXtoYofZ', { from, to, total: result.totalDocs })}{/if}
  </p>
  {#if result.docs.length === 0}
    <div class="g-card">
      <p>{data.query.q ? t('noMatches', { q: data.query.q }) : t('trashEmpty')}</p>
      {#if data.query.q}<p><a href={hrefWith({ q: null })}>{t('clearSearch')}</a></p>{/if}
    </div>
  {:else}
    <div class="g-table-wrap">
      <table class="g-table">
        <caption class="g-visually-hidden">{t('trashCaption', { x: plural })}</caption>
        <thead>
          <tr>
            <th scope="col">{titleLabel}</th>
            <th scope="col">{t('deletedAt')}</th>
            {#if drafts}<th scope="col">{t('status')}</th>{/if}
            <th scope="col">{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {#each result.docs as doc, i (doc.id)}
            {@const title = titleOf(doc)}
            <tr>
              <th scope="row">
                {#if collection.upload}
                  <!-- Trashed files are not served, so there is no thumbnail. -->
                  <span class="g-trash-file">
                    <span class="g-thumb-icon"><Icon name="file" /></span>
                    <span>
                      <bdi>{title}</bdi>
                      {#if doc.filename && doc.filename !== title}<span class="g-desc g-trash-filename" dir="ltr">{doc.filename}</span>{/if}
                    </span>
                  </span>
                {:else}
                  <bdi>{title}</bdi>
                {/if}
              </th>
              <td>{formatDate(doc.deletedAt, { time: true })}</td>
              {#if drafts}
                <td><StatusBadge status={doc._status === 'published' ? (doc._changed ? 'changed' : 'published') : 'draft'} /></td>
              {/if}
              <td>
                <div class="g-actions">
                  <form
                    method="POST"
                    action="?/untrash"
                    use:enhance={({ cancel }) => {
                      if (restoring) return cancel();
                      restoring = doc.id;
                      // Read now: the row is gone when the answer has been applied.
                      const done = t('itemRestored', { title });
                      const index = i;
                      return async ({ result: outcome }) => {
                        await after(outcome, done, index, 'restore');
                        restoring = null;
                      };
                    }}
                  >
                    <input type="hidden" name="id" value={doc.id} />
                    <button
                      type="submit"
                      id="g-trash-restore-{doc.id}"
                      class="g-btn g-btn--small"
                      aria-label={t('restoreX', { x: title })}
                      aria-disabled={restoring === doc.id}>{t('restore')}</button
                    >
                  </form>
                  <button
                    type="button"
                    id="g-trash-delete-{doc.id}"
                    class="g-btn g-btn--small g-btn--danger"
                    aria-label={t('deleteXPermanently', { x: title })}
                    onclick={() => {
                      pending = { id: doc.id, title, index: i };
                      deleteOpen = true;
                    }}>{t('deletePermanently')}</button
                  >
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <div class="g-list-foot">
    {#if result.totalPages > 1}
      <nav class="g-pagination" aria-label={t('pagination')}>
        {#if result.page > 1}
          <a class="g-btn g-btn--small" href={hrefWith({ page: String(result.page - 1) })} rel="prev">{t('previous')}</a>
        {/if}
        <span aria-current="page">{t('pageXofY', { page: result.page, pages: result.totalPages })}</span>
        {#if result.page < result.totalPages}
          <a class="g-btn g-btn--small" href={hrefWith({ page: String(result.page + 1) })} rel="next">{t('next')}</a>
        {/if}
      </nav>
    {:else}
      <span></span>
    {/if}
    <div class="g-per-page">
      <label class="g-label" for="g-per-page">{t('perPage')}</label>
      <select class="g-select" id="g-per-page" value={String(data.query.limit)} onchange={(e) => goto(hrefWith({ limit: e.currentTarget.value }), { reset: false })}>
        {#each collection.admin.pagination.limits as n (n)}
          <option value={String(n)}>{n}</option>
        {/each}
      </select>
    </div>
  </div>
{/if}

<ConfirmDialog
  bind:open={deleteOpen}
  title={t('deletePermanentlyTitle')}
  text={t('deletePermanentlyConfirm', { title: pending?.title ?? '' })}
  confirmLabel={t('deletePermanently')}
  action="?/deleteForever"
  fields={{ id: pending?.id ?? '' }}
  ondone={async (/** @type {any} */ outcome) => {
    if (pending) await after(outcome, t('itemDeletedForever', { title: pending.title }), pending.index, 'delete');
  }}
/>
