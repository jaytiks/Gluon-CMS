<script>
  import { tick } from 'svelte';
  import { goto, refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import { getAdmin, findCollection } from '../context.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { adminLang, formatDate, t } from '../i18n.js';
  import { dataFieldsOf } from '../form-utils.js';
  import { cellText, filterableFields, getPath } from '../list-utils.js';
  import { notify } from '../state.svelte.js';
  import FolderBar from '../FolderBar.svelte';
  import FolderDeleteDialog from '../FolderDeleteDialog.svelte';
  import FolderDialog from '../FolderDialog.svelte';
  import LocaleSwitch from '../LocaleSwitch.svelte';
  import Filters from '../Filters.svelte';
  import Icon from '../Icon.svelte';
  import StatusBadge from '../StatusBadge.svelte';
  import { summarizeDoc } from '../../admin/shared/summary.js';
  import { childrenOf, folderPath } from '../../uploads/folders.js';
  import { formatBytes } from '../../uploads/types.js';

  /** List view: search, filters, sorting and pagination, all kept in the URL. */
  let { data } = $props();
  const admin = getAdmin();
  const collection = $derived(findCollection(admin.config, data.collection));
  const plural = $derived(labelText(collection.labels.plural, adminLang, collection.slug));
  const singular = $derived(labelText(collection.labels.singular, adminLang, collection.slug));
  const topFields = $derived(dataFieldsOf(collection.fields));
  const columns = $derived(
    collection.admin.defaultColumns
      .map((/** @type {string} */ name) => topFields.find((f) => f.name === name) ?? (name === 'id' ? { name: 'id', type: 'text', label: t('id') } : null))
      .filter(Boolean)
  );
  const titleField = $derived(collection.admin.useAsTitle);
  const sortName = $derived(data.query.sort.replace(/^-/, ''));
  const sortDesc = $derived(data.query.sort.startsWith('-'));
  const sortable = $derived(new Set(topFields.filter((f) => ['text', 'textarea', 'email', 'number', 'date', 'select', 'checkbox'].includes(f.type) && !f.hasMany).map((f) => f.name)));
  const result = $derived(data.result);
  const locales = $derived(admin.config.localization?.locales ?? []);
  const localeQuery = $derived(data.locale && data.locale !== admin.config.localization?.defaultLocale ? `?locale=${data.locale}` : '');
  const drafts = $derived(Boolean(collection.versions?.drafts));
  const filterFields = $derived([
    ...filterableFields(collection.fields),
    ...(drafts ? [statusFilter()] : [])
  ]);
  const canCreate = $derived(admin.permissions?.collections[collection.slug]?.create);
  const from = $derived(result && result.totalDocs ? (result.page - 1) * result.limit + 1 : 0);
  const to = $derived(result ? Math.min(result.page * result.limit, result.totalDocs) : 0);
  const filtered = $derived(Boolean(data.query.q || data.query.filters.length));
  /** Upload collections show a grid of thumbnails unless the table is asked for. */
  const grid = $derived(Boolean(collection.upload) && page.url.searchParams.get('view') !== 'table');
  /** @param {any} doc */
  const summaryOf = (doc) => summarizeDoc({ slug: collection.slug, useAsTitle: titleField, upload: true }, doc);

  /**
   * A URL for this list with some parameters changed (null removes one). Going to another
   * page of results keeps everything else; changing anything else goes back to page 1.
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

  // --- folders (upload collections with `folders`) ---

  /** @type {{ id: string | null, missing: boolean, searching: boolean, canManage: boolean } | null} */
  const folder = $derived(data.folder ?? null);
  const allFolders = $derived(admin.folders[collection.slug] ?? []);
  const path = $derived(folderPath(allFolders, folder?.id ?? null));
  /** Folders in the open one. A search looks in all of them, so then none are listed. */
  const subfolders = $derived(folder && !folder.searching && !folder.missing ? childrenOf(allFolders, folder.id) : []);
  const canMoveFiles = $derived(Boolean(folder && admin.permissions?.collections[collection.slug]?.update));
  /** @type {{ mode: 'create' | 'rename' | 'move' | 'moveFiles' | 'delete' } | null} */
  let dialog = $state(null);
  /** The ids of the ticked files; other results start with none. */
  let selected = $derived(noneOf(data.result));
  /** @type {HTMLHeadingElement | undefined} */
  let heading = $state();

  /** @param {any} _result @returns {string[]} */
  function noneOf(_result) {
    return [];
  }

  /** @param {string} id @param {boolean} on */
  const select = (id, on) => (selected = on ? [...selected, id] : selected.filter((s) => s !== id));

  /** This list without a search or filters, in a folder. @param {string | null} id */
  function hrefTo(id) {
    const url = new URL(hrefWith({ q: null, folder: id }), page.url.origin);
    for (const key of [...url.searchParams.keys()]) if (key.startsWith('where[')) url.searchParams.delete(key);
    return url.pathname + url.search;
  }

  /** The form for a new file, which starts in the open folder. */
  const createHref = $derived.by(() => {
    const href = adminHref(admin.base, 'collections', collection.slug, 'create') + localeQuery;
    return folder?.id ? `${href}${localeQuery ? '&' : '?'}folder=${encodeURIComponent(folder.id)}` : href;
  });

  async function clearSelection() {
    selected = [];
    await tick();
    /** @type {HTMLElement | null} */ (document.querySelector('.g-media-select input'))?.focus();
  }

  /**
   * After a folder action: say what happened and show the result.
   * @param {string} message @param {string | null} [to]  the folder to open, when this one is gone
   */
  async function folderDone(message, to) {
    dialog = null;
    notify(message);
    if (to === undefined) await refreshAll();
    else await goto(hrefTo(to));
    await tick();
    // What opened the dialog may be gone.
    if (!document.activeElement || document.activeElement === document.body) heading?.focus();
  }

  /** @param {any} doc */
  const titleOf = (doc) => {
    const v = titleField === 'id' ? doc.id : doc[titleField];
    return v === null || v === undefined || v === '' ? t('untitled') : String(v);
  };

  /** `_status` as a filter: published or draft (in the language being listed). */
  function statusFilter() {
    const field = {
      name: '_status',
      type: 'select',
      label: t('status'),
      options: [
        { value: 'published', label: t('statusPublished') },
        { value: 'draft', label: t('statusDraft') }
      ]
    };
    return { path: '_status', label: t('status'), field, operators: ['equals', 'not_equals'] };
  }

  /** What is typed; follows the address when that changes. */
  let q = $derived(data.query.q);

  /** @param {SubmitEvent} e */
  function search(e) {
    e.preventDefault();
    goto(hrefWith({ q: q.trim() || null }), { reset: false });
  }

  /** @param {string} name */
  function sortBy(name) {
    const next = sortName === name && !sortDesc ? `-${name}` : name;
    goto(hrefWith({ sort: next }), { reset: false });
  }
</script>

{#snippet checkbox(/** @type {any} */ doc)}
  <label class="g-media-select">
    <input type="checkbox" aria-label={t('selectX', { x: titleOf(doc) })} checked={selected.includes(doc.id)} onchange={(e) => select(doc.id, e.currentTarget.checked)} />
  </label>
{/snippet}

<!-- The folder a file is in, as a path. -->
{#snippet place(/** @type {any} */ doc)}
  {@const parts = folderPath(allFolders, doc.folder ?? null)}
  {#each parts as f, i (f.id)}{i ? ' › ' : ''}<bdi>{f.name}</bdi>{:else}{t('topLevel')}{/each}
{/snippet}

<svelte:head><title>{plural} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  <h1 bind:this={heading} tabindex="-1">{plural}</h1>
  {#if locales.length > 1}<LocaleSwitch {locales} current={data.locale} />{/if}
  {#if data.trash}
    <a class="g-btn" href={adminHref(admin.base, 'collections', collection.slug, 'trash') + localeQuery}>
      <Icon name="trash" />
      {t('trashLink', { n: data.trash.total })}
    </a>
  {/if}
  {#if canCreate}
    <a class="g-btn g-btn--primary" href={createHref}>
      <Icon name="plus" />
      {t('createX', { x: singular })}
    </a>
  {/if}
</div>
{#if collection.admin.description}<p class="g-desc" style="margin-block-end: 1rem">{labelText(collection.admin.description, adminLang)}</p>{/if}

<div class="g-toolbar">
  {#if collection.search || collection.admin.listSearchableFields.length}
    <form class="g-search" role="search" method="GET" onsubmit={search}>
      {#each [...page.url.searchParams] as [k, v] (k + v)}
        {#if k !== 'q' && k !== 'page'}<input type="hidden" name={k} value={v} />{/if}
      {/each}
      <div class="g-field">
        <label class="g-label" for="g-list-search">{t('searchX', { x: plural.toLowerCase() })}</label>
        <input class="g-input" id="g-list-search" type="search" name="q" bind:value={q} />
      </div>
      <button class="g-btn" type="submit"><Icon name="search" />{t('search')}</button>
    </form>
  {/if}
</div>

<Filters fields={filterFields} filters={data.query.filters} {hrefWith} />

{#if collection.upload}
  <nav class="g-view-switch" aria-label={t('viewAs')}>
    <a class="g-btn g-btn--small" href={hrefWith({ view: null })} aria-current={grid ? 'page' : undefined}><Icon name="grid" /> {t('mediaGrid')}</a>
    <a class="g-btn g-btn--small" href={hrefWith({ view: 'table' })} aria-current={grid ? undefined : 'page'}><Icon name="table" /> {t('mediaTable')}</a>
  </nav>
{/if}

{#if folder?.searching}
  {#if result?.docs.length}
    <p class="g-desc">{t('searchedAllFolders')} <a href={hrefTo(folder.id)}>{t('clearSearch')}</a></p>
  {/if}
{:else if folder && !folder.missing}
  <FolderBar root={plural} {path} canManage={folder.canManage} {hrefTo} onaction={(mode) => (dialog = { mode })} />
{/if}

{#if folder?.missing && !data.error}
  <div class="g-card">
    <p>{t('folderGone')}</p>
    <p><a href={hrefTo(null)}>{t('topLevel')}</a></p>
  </div>
{:else if data.error}
  <div class="g-alert g-alert--error" role="alert">{t('filterError', { message: data.error })}</div>
{:else if result}
  <p role="status" class="g-desc" style="margin-block-end: 0.5rem">
    {#if result.totalDocs}{t('showingXtoYofZ', { from, to, total: result.totalDocs })}{/if}
  </p>
  {#if canMoveFiles}
    <div class="g-selection" class:g-selection--active={selected.length}>
      <p role="status">{#if selected.length}{t('nSelected', { n: selected.length })}{/if}</p>
      {#if selected.length}
        <button type="button" class="g-btn g-btn--small" onclick={() => (dialog = { mode: 'moveFiles' })}>{t('moveToDots')}</button>
        <button type="button" class="g-btn g-btn--small g-btn--ghost" onclick={clearSelection}>{t('clearSelection')}</button>
      {/if}
    </div>
  {/if}
  {#if grid && subfolders.length}
    <ul class="g-folder-grid" aria-label={t('folders')}>
      {#each subfolders as f (f.id)}
        <li>
          <a class="g-folder-card" href={hrefTo(f.id)}><Icon name="folder" /><bdi>{f.name}</bdi></a>
        </li>
      {/each}
    </ul>
  {/if}
  {#if result.docs.length === 0 && subfolders.length && grid}
    <!-- Only folders here. -->
  {:else if result.docs.length === 0 && folder?.id && !filtered && !subfolders.length}
    <div class="g-card">
      <p>{t('folderEmpty')}</p>
      {#if canCreate}<p><a class="g-btn" href={createHref}><Icon name="plus" />{t('createX', { x: singular })}</a></p>{/if}
    </div>
  {:else if result.docs.length === 0 && !subfolders.length}
    <div class="g-card">
      <p>{filtered ? t('noResults', { x: plural.toLowerCase() }) : t('emptyCollection', { x: plural.toLowerCase() })}</p>
      {#if filtered}<p><a href={folder ? hrefTo(folder.id) : hrefWith({ q: null })}>{t('clearSearch')}</a></p>{/if}
    </div>
  {:else if grid}
    <ul class="g-media-grid">
      {#each result.docs as doc (doc.id)}
        {@const s = summaryOf(doc)}
        <li class="g-media-item">
          {#if canMoveFiles}{@render checkbox(doc)}{/if}
          <a class="g-media-card" href={adminHref(admin.base, 'collections', collection.slug, doc.id) + localeQuery}>
            <span class="g-media-thumb">
              {#if s.thumbnail}<img src={s.thumbnail} alt="" loading="lazy" />{:else}<Icon name="file" />{/if}
            </span>
            <span class="g-media-title">{titleOf(doc)}</span>
            <span class="g-desc" dir="ltr">{doc.filename}{doc.filesize ? ` · ${formatBytes(doc.filesize)}` : ''}</span>
            {#if folder?.searching}<span class="g-desc">{@render place(doc)}</span>{/if}
          </a>
        </li>
      {/each}
    </ul>
  {:else}
    <div class="g-table-wrap">
      <table class="g-table">
        <caption class="g-visually-hidden">
          {t('tableCaption', {
            x: plural,
            field: labelText(topFields.find((f) => f.name === sortName)?.label, adminLang, sortName),
            dir: sortDesc ? t('sortedDesc') : t('sortedAsc')
          })}
        </caption>
        <thead>
          <tr>
            {#if canMoveFiles}<th scope="col"><span class="g-visually-hidden">{t('select')}</span></th>{/if}
            {#each columns as col (col.name)}
              {@const label = labelText(col.label, adminLang, col.name)}
              <th scope="col" aria-sort={sortName === col.name ? (sortDesc ? 'descending' : 'ascending') : undefined}>
                {#if sortable.has(col.name)}
                  <button type="button" class="g-sort" onclick={() => sortBy(col.name)}>
                    {label}
                    <Icon name={sortName === col.name ? (sortDesc ? 'sortDesc' : 'sortAsc') : 'sortNone'} />
                    <span class="g-visually-hidden">({t('sortBy', { x: label })})</span>
                  </button>
                {:else}
                  {label}
                {/if}
              </th>
            {/each}
            {#if folder?.searching}<th scope="col">{t('folder')}</th>{/if}
            {#if drafts}<th scope="col">{t('status')}</th>{/if}
          </tr>
        </thead>
        <tbody>
          {#each subfolders as f (f.id)}
            <tr>
              {#if canMoveFiles}<td></td>{/if}
              <th scope="row" colspan={columns.length + (drafts ? 1 : 0)}>
                <a class="g-folder-link" href={hrefTo(f.id)}><Icon name="folder" /><bdi>{f.name}</bdi></a>
              </th>
            </tr>
          {/each}
          {#each result.docs as doc (doc.id)}
            <tr>
              {#if canMoveFiles}<td>{@render checkbox(doc)}</td>{/if}
              {#each columns as col, i (col.name)}
                {#if i === 0}
                  <th scope="row">
                    <a href={adminHref(admin.base, 'collections', collection.slug, doc.id) + localeQuery}>
                      {col.name === titleField ? titleOf(doc) : cellText(col, getPath(doc, col.name), (d) => formatDate(d)) || titleOf(doc)}
                    </a>
                  </th>
                {:else}
                  <td>{cellText(col, getPath(doc, col.name), (d) => formatDate(d, { time: col.system }))}</td>
                {/if}
              {/each}
              {#if folder?.searching}<td>{@render place(doc)}</td>{/if}
              {#if drafts}
                {@const plan = data.schedules?.[doc.id]}
                <td>
                  <StatusBadge status={doc._status === 'published' ? (doc._changed ? 'changed' : 'published') : 'draft'} />
                  {#if plan?.failed}
                    <span class="g-badge g-badge--error g-badge--plan">{t('badgeScheduleFailed')}</span>
                  {:else}
                    {#if plan?.publishAt}<span class="g-badge g-badge--plan">{t('badgeScheduled', { date: formatDate(plan.publishAt, { time: true }) })}</span>{/if}
                    {#if plan?.unpublishAt}<span class="g-badge g-badge--plan">{t('badgeUntil', { date: formatDate(plan.unpublishAt, { time: true }) })}</span>{/if}
                  {/if}
                </td>
              {/if}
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

{#if dialog?.mode === 'delete'}
  {@const open = path.at(-1)}
  {#if open}<FolderDeleteDialog folder={open} trash={Boolean(collection.trash)} onclose={() => (dialog = null)} ondone={folderDone} />{/if}
{:else if dialog}
  <FolderDialog
    mode={dialog.mode}
    slug={collection.slug}
    folder={path.at(-1) ?? null}
    ids={selected}
    onclose={() => (dialog = null)}
    ondone={folderDone}
  />
{/if}
