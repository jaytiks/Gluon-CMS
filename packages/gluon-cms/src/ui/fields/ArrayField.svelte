<script>
  import { tick, untrack } from 'svelte';
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { dataFieldsOf, duplicateRow, emptyRow, joinPath, within } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang, t } from '../i18n.js';
  import Fields from './Fields.svelte';
  import Icon from '../Icon.svelte';
  import Portal from '../Portal.svelte';
  import Modal from '../Modal.svelte';

  /**
   * A repeating group of fields (array), or a list of blocks of different kinds (blocks). Every
   * row action is a button that works from the keyboard: move up, move down, duplicate, remove,
   * collapse. Adding a block first asks which kind.
   */
  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, schemaPath, readOnly } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const label = $derived(labelText(field.label, adminLang, field.name));
  const singular = $derived(labelText(field.labels?.singular, adminLang, t('row')));
  const plural = $derived(labelText(field.labels?.plural, adminLang, label));
  const rows = $derived(Array.isArray(value) ? value : []);
  const atMax = $derived(field.maxRows !== undefined && rows.length >= field.maxRows);
  const isBlocks = $derived(field.type === 'blocks');
  let choosing = $state(false);

  /** @param {any} row */
  const blockOf = (row) => (isBlocks ? field.blocks.find((/** @type {any} */ b) => b.slug === row?.blockType) : null);
  /** @param {any} block */
  const blockLabel = (block) => labelText(block?.labels?.singular, adminLang, block?.slug ?? t('row'));
  /** @param {any} row */
  const fieldsOf = (row) => (isBlocks ? (blockOf(row)?.fields ?? null) : field.fields);
  /** @param {any} row */
  const rowSchemaPath = (row) => (isBlocks ? joinPath(schemaPath, row?.blockType) : schemaPath);

  /** @type {Record<string, boolean>} */
  let collapsed = $state({});
  untrack(() => {
    if (field.admin?.initCollapsed) for (const r of rows) collapsed[r.id] = true;
  });

  const rowHasError = (/** @type {number} */ i) => Object.keys(form.errors).some((p) => within(p, `${path}.${i}`));

  // Open rows that hold errors after a failed save, or when the error summary points into them.
  $effect(() => {
    const paths = form.reveal.paths;
    void form.reveal.version;
    rows.forEach((r, i) => {
      if (paths.some((p) => within(p, `${path}.${i}`))) collapsed[r.id] = false;
    });
  });

  /** @param {number} i */
  const rowName = (i) => {
    /** The first text field of a row names it in its header ("Link 2: Contact"). */
    const titleField = dataFieldsOf(fieldsOf(rows[i]) ?? []).find((f) => f.type === 'text');
    const title = titleField ? rows[i]?.[titleField.name] : null;
    const base = isBlocks ? t('blockN', { x: blockLabel(blockOf(rows[i]) ?? { slug: rows[i]?.blockType }), n: i + 1 }) : t('rowN', { x: singular, n: i + 1 });
    return typeof title === 'string' && title.trim() ? `${base}: ${title.trim()}` : base;
  };

  /** @param {string} rowId @param {string} selector */
  async function focusIn(rowId, selector) {
    await tick();
    const el = /** @type {HTMLElement | null} */ (document.querySelector(`[data-row="${rowId}"] ${selector}`));
    el?.focus();
  }

  async function add() {
    if (atMax || readOnly) return;
    if (isBlocks) {
      if (field.blocks.length === 1) return addBlock(field.blocks[0]);
      choosing = true;
      return;
    }
    const row = emptyRow(field.fields);
    value = [...rows, row];
    form.validate(path, field, value);
    form.announce(t('rowN', { x: singular, n: rows.length }));
    await focusIn(row.id, '.g-array-row-body :is(input, select, textarea, [contenteditable="true"])');
  }

  /** @param {any} block */
  async function addBlock(block) {
    choosing = false;
    /** @type {Record<string, any>} */
    const row = { ...emptyRow(block.fields), blockType: block.slug };
    value = [...rows, row];
    form.validate(path, field, value);
    form.announce(t('blockN', { x: blockLabel(block), n: rows.length }));
    await tick();
    await focusIn(row.id, '.g-array-row-body :is(input, select, textarea, [contenteditable="true"])');
  }

  /** @param {number} i @param {number} to @param {'up' | 'down'} dir */
  async function move(i, to, dir) {
    if (readOnly || to < 0 || to >= rows.length) return;
    const next = [...rows];
    const [row] = next.splice(i, 1);
    next.splice(to, 0, row);
    form.clearErrors(path);
    value = next;
    form.announce(t('movedTo', { x: t('rowN', { x: singular, n: i + 1 }), n: to + 1 }));
    const atEdge = (dir === 'up' && to === 0) || (dir === 'down' && to === rows.length - 1);
    await focusIn(row.id, `[data-action="${atEdge ? (dir === 'up' ? 'down' : 'up') : dir}"]`);
  }

  /** @param {number} i */
  async function duplicate(i) {
    if (atMax || readOnly) return;
    const copy = duplicateRow($state.snapshot(rows[i]));
    const next = [...rows];
    next.splice(i + 1, 0, copy);
    form.clearErrors(path);
    value = next;
    form.announce(t('rowN', { x: singular, n: i + 2 }));
    await focusIn(copy.id, '[data-action="duplicate"]');
  }

  /** @param {number} i */
  async function remove(i) {
    if (readOnly) return;
    const name = rowName(i);
    const next = rows.filter((_, j) => j !== i);
    form.clearErrors(path);
    value = next;
    form.announce(t('removed', { x: name }));
    await tick();
    const target = next[i] ?? next[i - 1];
    if (target) await focusIn(target.id, '[data-action="remove"]');
    else document.getElementById(`${id}-add`)?.focus();
  }
</script>

<fieldset class="g-group g-array" {id} tabindex="-1" aria-describedby={error ? `${id}-err` : undefined}>
  <legend>
    {label}
    {#if field.required || field.minRows}<span class="g-req" aria-hidden="true">*</span>{/if}
  </legend>
  {#if field.admin?.description}<p class="g-desc">{labelText(field.admin.description, adminLang)}</p>{/if}
  {#if error}<p class="g-error" id="{id}-err">{error}</p>{/if}

  {#if rows.length === 0}
    <p class="g-empty">{t('noRows', { x: plural.toLowerCase() })}</p>
  {:else}
    <ol class="g-array-rows">
      {#each rows as row, i (row.id)}
        {@const name = rowName(i)}
        {@const headId = `${id}-${row.id}-head`}
        <li class="g-array-row" class:g-array-row--error={rowHasError(i)} data-row={row.id}>
          <div class="g-array-row-head">
            <button
              type="button"
              class="g-btn g-btn--ghost g-btn--small g-icon-btn"
              aria-expanded={!collapsed[row.id]}
              aria-controls="{id}-{row.id}-body"
              aria-label={collapsed[row.id] ? t('expand', { x: name }) : t('collapse', { x: name })}
              onclick={() => (collapsed[row.id] = !collapsed[row.id])}
            >
              <Icon name={collapsed[row.id] ? 'chevronDown' : 'chevronUp'} />
            </button>
            <span class="g-array-row-title" id={headId}>{name}</span>
            {#if rowHasError(i)}<span class="g-badge g-badge--error">{t('hasErrors')}</span>{/if}
            {#if !readOnly}
              <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" data-action="up" aria-label={t('moveUp', { x: name })} title={t('moveUp', { x: name })} aria-disabled={i === 0} onclick={() => move(i, i - 1, 'up')}>
                <Icon name="up" />
              </button>
              <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" data-action="down" aria-label={t('moveDown', { x: name })} title={t('moveDown', { x: name })} aria-disabled={i === rows.length - 1} onclick={() => move(i, i + 1, 'down')}>
                <Icon name="down" />
              </button>
              <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" data-action="duplicate" aria-label={t('duplicate', { x: name })} title={t('duplicate', { x: name })} aria-disabled={atMax} onclick={() => duplicate(i)}>
                <Icon name="copy" />
              </button>
              <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" data-action="remove" aria-label={t('remove', { x: name })} title={t('remove', { x: name })} onclick={() => remove(i)}>
                <Icon name="trash" />
              </button>
            {/if}
          </div>
          <div class="g-array-row-body" id="{id}-{row.id}-body" role="group" aria-labelledby={headId} hidden={collapsed[row.id]}>
            {#if fieldsOf(row)}
              <Fields fields={fieldsOf(row)} bind:data={value[i]} path={joinPath(path, i)} schemaPath={rowSchemaPath(row)} />
            {:else}
              <p class="g-alert">{t('unknownBlock', { x: row.blockType })}</p>
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  {/if}

  <div class="g-array-head">
    {#if !readOnly}
      <button type="button" class="g-btn g-btn--small" id="{id}-add" aria-disabled={atMax} onclick={add}>
        <Icon name="plus" />
        {isBlocks ? t('addBlock') : t('addRow', { x: singular.toLowerCase() })}
      </button>
    {/if}
    {#if field.maxRows !== undefined}<span class="g-desc">{t('rowsCount', { n: rows.length, max: field.maxRows })}</span>{/if}
  </div>
</fieldset>

{#if choosing}
  <Portal>
    <Modal title={t('addBlockTitle')} onclose={() => (choosing = false)} describedBy="{id}-choose-desc">
      <p class="g-desc" id="{id}-choose-desc">{t('chooseBlockType')}</p>
      <ul class="g-block-choices">
        {#each field.blocks as block (block.slug)}
          <li>
            <button type="button" class="g-block-choice" data-initial-focus onclick={() => addBlock(block)}>
              <strong>{blockLabel(block)}</strong>
              {#if block.description}<span class="g-desc">{labelText(block.description, adminLang)}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    </Modal>
  </Portal>
{/if}
