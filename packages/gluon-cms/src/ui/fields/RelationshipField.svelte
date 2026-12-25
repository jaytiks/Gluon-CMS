<script>
  import { tick, untrack } from 'svelte';
  import { getForm } from '../form-context.js';
  import { getAdmin, findCollection } from '../context.js';
  import { fieldId } from '../state.svelte.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { adminLang, t } from '../i18n.js';
  import FieldShell from './FieldShell.svelte';
  import Combobox from '../Combobox.svelte';
  import FolderSelect from '../FolderSelect.svelte';
  import InlineCreate from '../InlineCreate.svelte';
  import Icon from '../Icon.svelte';

  /**
   * Relationship and upload fields: the chosen documents (with thumbnails for files), a search
   * box to add one, and for uploads a button to upload a new file without leaving the page.
   * Values are ids, or `{ relationTo, value }` for fields that link to several collections.
   */
  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, schemaPath, readOnly } = $props();
  const form = getForm();
  const admin = getAdmin();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const targets = $derived(/** @type {string[]} */ ([field.relationTo].flat()));
  const isUpload = $derived(field.type === 'upload');
  let target = $state(untrack(() => /** @type {string} */ ([field.relationTo].flat()[0])));
  let creating = $state(false);
  /** Look in this folder only; null for all. Another collection has other folders. */
  let folder = $derived(allFolders(target));
  const hasFolders = $derived(isUpload && Boolean(admin.folders[target]));

  /** @param {string} _target @returns {string | null} */
  function allFolders(_target) {
    return null;
  }

  /** The value as a list of `{ relationTo, id }`. */
  const chosen = $derived.by(() => {
    const list = field.hasMany ? (Array.isArray(value) ? value : []) : value === null || value === undefined ? [] : [value];
    return list
      .map((/** @type {any} */ v) => (field.polymorphic ? { relationTo: v?.relationTo, id: idOf(v?.value) } : { relationTo: targets[0], id: idOf(v) }))
      .filter((/** @type {any} */ v) => typeof v.id === 'string' && v.id);
  });
  const exclude = $derived(new Set(chosen.map((/** @type {any} */ c) => `${c.relationTo}:${c.id}`)));
  const full = $derived(!field.hasMany && chosen.length > 0);
  const atMax = $derived(field.hasMany && field.maxRows !== undefined && chosen.length >= field.maxRows);

  /** @param {any} v */
  function idOf(v) {
    return v && typeof v === 'object' ? v.id : v;
  }
  /** @param {string} slug */
  const collectionLabel = (slug) => {
    const c = findCollection(admin.config, slug);
    return c ? labelText(c.labels.singular, adminLang, slug) : slug;
  };
  const canCreate = $derived(isUpload && admin.permissions?.collections?.[target]?.create);

  /** @param {{ relationTo: string, id: string }[]} list */
  function setList(list) {
    const raw = list.map((c) => (field.polymorphic ? { relationTo: c.relationTo, value: c.id } : c.id));
    value = field.hasMany ? raw : (raw[0] ?? null);
    form.validate(path, field, value);
  }

  /** @param {import('../../admin/shared/summary.js').RelatedSummary} item */
  async function add(item) {
    form.addRelated([item]);
    setList(field.hasMany ? [...chosen, { relationTo: item.relationTo, id: item.id }] : [{ relationTo: item.relationTo, id: item.id }]);
    form.announce(t('added', { x: item.title }));
    await tick();
    if (!field.hasMany) document.getElementById(`${id}-remove-0`)?.focus();
  }

  /** @param {number} i */
  async function remove(i) {
    const name = titleOf(chosen[i]);
    setList(chosen.filter((/** @type {any} */ _, j) => j !== i));
    form.announce(t('removed', { x: name }));
    await tick();
    const next = document.getElementById(`${id}-remove-${Math.min(i, chosen.length - 1)}`);
    (next ?? document.getElementById(`${id}-search`))?.focus();
  }

  /** @param {number} i @param {number} to */
  async function move(i, to) {
    if (to < 0 || to >= chosen.length) return;
    const next = [...chosen];
    const [item] = next.splice(i, 1);
    next.splice(to, 0, item);
    setList(next);
    form.announce(t('movedTo', { x: titleOf(item), n: to + 1 }));
    await tick();
    document.getElementById(`${id}-${to > i ? 'down' : 'up'}-${to}`)?.focus();
  }

  /** @param {{ relationTo: string, id: string }} c */
  const summary = (c) => form.related[`${c.relationTo}:${c.id}`];
  /** @param {{ relationTo: string, id: string }} c */
  const titleOf = (c) => (inTrash(c) ? t('inTrash') : (summary(c)?.title ?? t('notReadable', { id: c.id })));
  /** A linked document in the trash: nothing else about it is shown. @param {{ relationTo: string, id: string }} c */
  const inTrash = (c) => Boolean(summary(c)?.trashed);
</script>

<FieldShell {field} {id} {error} as="fieldset">
  {#if chosen.length === 0}
    <p class="g-empty">{t('noneSelected')}</p>
  {:else}
    <ul class="g-rel-list" class:g-rel-list--files={isUpload}>
      {#each chosen as c, i (`${c.relationTo}:${c.id}`)}
        {@const s = summary(c)}
        <li class="g-rel-item">
          {#if isUpload}
            {#if s?.thumbnail}<img class="g-rel-thumb" src={s.thumbnail} alt="" loading="lazy" />{:else}<span class="g-rel-thumb g-thumb-icon"><Icon name="file" /></span>{/if}
          {/if}
          <span class="g-rel-title">
            {#if inTrash(c)}
              {t('inTrash')}
            {:else if s}
              <a href={adminHref(admin.base, 'collections', c.relationTo, c.id)} target="_blank" rel="noopener">{s.title}</a>
            {:else}
              {t('notReadable', { id: c.id })}
            {/if}
            {#if field.polymorphic}<span class="g-badge">{collectionLabel(c.relationTo)}</span>{/if}
            {#if isUpload && s?.width && s?.height}<span class="g-desc">{t('dimensions', { w: s.width, h: s.height })}</span>{/if}
          </span>
          {#if !readOnly}
            {#if field.hasMany}
              <button type="button" id="{id}-up-{i}" class="g-btn g-btn--ghost g-btn--small g-icon-btn" aria-label={t('moveUp', { x: titleOf(c) })} title={t('moveUp', { x: titleOf(c) })} aria-disabled={i === 0} onclick={() => move(i, i - 1)}><Icon name="up" /></button>
              <button type="button" id="{id}-down-{i}" class="g-btn g-btn--ghost g-btn--small g-icon-btn" aria-label={t('moveDown', { x: titleOf(c) })} title={t('moveDown', { x: titleOf(c) })} aria-disabled={i === chosen.length - 1} onclick={() => move(i, i + 1)}><Icon name="down" /></button>
            {/if}
            <button type="button" id="{id}-remove-{i}" class="g-btn g-btn--ghost g-btn--small g-icon-btn" aria-label={t('remove', { x: titleOf(c) })} title={t('remove', { x: titleOf(c) })} onclick={() => remove(i)}><Icon name="trash" /></button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if !readOnly && !full && !atMax}
    <div class="g-rel-add">
      {#if targets.length > 1}
        <label class="g-rel-target">
          <span class="g-visually-hidden">{t('collection')}</span>
          <select class="g-select" bind:value={target}>
            {#each targets as slug (slug)}<option value={slug}>{collectionLabel(slug)}</option>{/each}
          </select>
        </label>
      {/if}
      <span class="g-visually-hidden" id="{id}-search-label">{t('chooseX', { x: collectionLabel(target).toLowerCase() })}</span>
      {#key `${target}:${folder}`}
        <Combobox
          id="{id}-search"
          labelledby="{id}-search-label"
          invalid={Boolean(error)}
          thumbnails={isUpload}
          placeholder={t('searchX', { x: collectionLabel(target).toLowerCase() })}
          {exclude}
          search={(q, page) => form.search({ field: schemaPath, path, relationTo: target, q, page, folder: folder ?? undefined })}
          onselect={add}
        />
      {/key}
      {#if hasFolders}
        <div class="g-rel-target">
          <label class="g-visually-hidden" for="{id}-folder">{t('folder')}</label>
          <FolderSelect id="{id}-folder" slug={target} allLabel={t('allFolders')} bind:value={folder} />
        </div>
      {/if}
      {#if canCreate}
        <button type="button" class="g-btn g-btn--small" onclick={() => (creating = true)}><Icon name="upload" /> {t('uploadNew')}</button>
      {/if}
    </div>
  {/if}
</FieldShell>

{#if creating}
  <InlineCreate slug={target} {folder} onclose={() => (creating = false)} oncreated={add} />
{/if}
