<script>
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { labelText } from '../admin/shared/labels.js';
  import { adminLang, t } from './i18n.js';
  import { operatorLabel } from './list-utils.js';
  import Icon from './Icon.svelte';

  /**
   * The filter editor. Each row is "field · condition · value"; rows are combined with AND and
   * written to the URL in the REST API's syntax (`where[price][greater_than]=2`).
   * @type {{ fields: { path: string, label: string, field: any, operators: string[] }[], filters: { field: string, op: string, value: string }[], hrefWith: (c: Record<string, string | null>) => string }}
   */
  let { fields, filters, hrefWith } = $props();
  let open = $state(untrack(() => filters.length > 0));
  let rows = $state(untrack(() => filters.map((f) => ({ ...f }))));
  const uid = $props.id();

  /** @param {string} path */
  const meta = (path) => fields.find((f) => f.path === path);

  function addRow() {
    const first = fields[0];
    if (!first) return;
    rows.push({ field: first.path, op: first.operators[0], value: '' });
  }

  function apply() {
    const url = new URL(hrefWith({}), page.url.origin);
    for (const key of [...url.searchParams.keys()]) if (key.startsWith('where[')) url.searchParams.delete(key);
    for (const r of rows) {
      const value = r.op === 'exists' && r.value === '' ? 'true' : r.value;
      if (!r.field || !r.op || value === '') continue;
      url.searchParams.append(`where[${r.field}][${r.op}]`, value);
    }
    goto(url.pathname + url.search);
  }

  function clear() {
    rows = [];
    apply();
  }
</script>

{#if fields.length}
  <div class="g-filters">
    <button type="button" class="g-btn g-btn--small" aria-expanded={open} aria-controls="g-filters-{uid}" onclick={() => (open = !open)}>
      <Icon name="filter" />
      {filters.length ? t('filtersCount', { n: filters.length }) : t('filters')}
    </button>
    <div id="g-filters-{uid}" class="g-card" style="margin-block-start: 0.5rem" hidden={!open}>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        {#if rows.length}
          <ol class="g-filter-rows">
            {#each rows as row, i (i)}
              {@const m = meta(row.field)}
              <li class="g-filter-row">
                <div class="g-field">
                  <label class="g-label" for="g-f-{uid}-{i}-field">{t('field')}</label>
                  <select
                    class="g-select"
                    id="g-f-{uid}-{i}-field"
                    value={row.field}
                    onchange={(e) => {
                      row.field = e.currentTarget.value;
                      row.op = meta(row.field)?.operators[0] ?? 'equals';
                      row.value = '';
                    }}
                  >
                    {#each fields as f (f.path)}<option value={f.path}>{f.label}</option>{/each}
                  </select>
                </div>
                <div class="g-field">
                  <label class="g-label" for="g-f-{uid}-{i}-op">{t('operator')}</label>
                  <select class="g-select" id="g-f-{uid}-{i}-op" bind:value={row.op}>
                    {#each m?.operators ?? [] as op (op)}<option value={op}>{operatorLabel(op)}</option>{/each}
                  </select>
                </div>
                <div class="g-field">
                  <label class="g-label" for="g-f-{uid}-{i}-value">{t('value')}</label>
                  {#if row.op === 'exists' || m?.field.type === 'checkbox'}
                    <select class="g-select" id="g-f-{uid}-{i}-value" bind:value={row.value}>
                      <option value="true">{t('yes')}</option>
                      <option value="false">{t('no')}</option>
                    </select>
                  {:else if m?.field.type === 'select'}
                    <select class="g-select" id="g-f-{uid}-{i}-value" bind:value={row.value}>
                      <option value="">—</option>
                      {#each m.field.options as o (o.value)}<option value={o.value}>{labelText(o.label, adminLang, o.value)}</option>{/each}
                    </select>
                  {:else if m?.field.type === 'date'}
                    <input class="g-input" type="date" id="g-f-{uid}-{i}-value" bind:value={row.value} />
                  {:else}
                    <input
                      class="g-input"
                      type="text"
                      inputmode={m?.field.type === 'number' ? 'decimal' : undefined}
                      id="g-f-{uid}-{i}-value"
                      bind:value={row.value}
                    />
                  {/if}
                </div>
                <button type="button" class="g-btn g-btn--ghost g-icon-btn" aria-label={t('removeFilter', { n: i + 1 })} onclick={() => rows.splice(i, 1)}>
                  <Icon name="close" />
                </button>
              </li>
            {/each}
          </ol>
        {/if}
        <div class="g-actions">
          <button type="button" class="g-btn g-btn--small" onclick={addRow}><Icon name="plus" />{t('addFilter')}</button>
          <button type="submit" class="g-btn g-btn--small g-btn--primary">{t('applyFilters')}</button>
          {#if filters.length}<button type="button" class="g-btn g-btn--small g-btn--ghost" onclick={clear}>{t('clearFilters')}</button>{/if}
        </div>
      </form>
    </div>
  </div>
{/if}
