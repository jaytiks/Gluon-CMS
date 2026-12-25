<script>
  import { getForm } from '../form-context.js';
  import { namesOf, joinPath, within } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang, t } from '../i18n.js';
  import Fields from './Fields.svelte';

  /**
   * Tabs following the WAI-ARIA pattern: arrow keys move between tabs, Home/End jump to the
   * ends, Tab moves into the panel. Every panel stays in the page, so values and errors in
   * hidden tabs are kept; a tab shows how many of its fields have errors.
   */
  /** @type {{ field: any, data: any, path: string, schemaPath: string }} */
  let { field, data = $bindable(), path, schemaPath } = $props();
  const form = getForm();
  const pid = $props.id();
  const uid = `g-tabs-${pid}`;
  let selected = $state(0);
  /** @type {HTMLButtonElement[]} */
  const buttons = [];

  const tabPaths = $derived(field.tabs.map((/** @type {any} */ tab) => [...namesOf(tab.fields)].map((n) => joinPath(path, n))));
  /** @param {string[]} list @param {string[]} paths */
  const holds = (list, paths) => paths.some((p) => list.some((n) => within(p, n)));
  const errorCounts = $derived(tabPaths.map((/** @type {string[]} */ list) => Object.keys(form.errors).filter((p) => list.some((n) => within(p, n))).length));

  $effect(() => {
    void form.reveal.version;
    const paths = form.reveal.paths;
    if (!paths.length || holds(tabPaths[selected], paths)) return;
    const i = tabPaths.findIndex((/** @type {string[]} */ list) => holds(list, paths));
    if (i >= 0) selected = i;
  });

  /** @param {KeyboardEvent} e @param {number} i */
  function onkeydown(e, i) {
    const n = field.tabs.length;
    const rtl = getComputedStyle(/** @type {Element} */ (e.currentTarget)).direction === 'rtl';
    /** @type {number | null} */
    let next = null;
    if (e.key === 'ArrowRight') next = rtl ? i - 1 : i + 1;
    else if (e.key === 'ArrowLeft') next = rtl ? i + 1 : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next === null) return;
    e.preventDefault();
    selected = (next + n) % n;
    buttons[selected]?.focus();
  }
</script>

<div>
  <div class="g-tablist" role="tablist">
    {#each field.tabs as tab, i (i)}
      <button
        type="button"
        role="tab"
        class="g-tab"
        id="{uid}-tab-{i}"
        aria-selected={selected === i}
        aria-controls="{uid}-panel-{i}"
        tabindex={selected === i ? 0 : -1}
        bind:this={buttons[i]}
        onclick={() => (selected = i)}
        onkeydown={(e) => onkeydown(e, i)}
      >
        {labelText(tab.label, adminLang, `Tab ${i + 1}`)}
        {#if errorCounts[i]}<span class="g-badge g-badge--error">{t('tabErrors', { n: errorCounts[i] })}</span>{/if}
      </button>
    {/each}
  </div>
  {#each field.tabs as tab, i (i)}
    <div role="tabpanel" id="{uid}-panel-{i}" aria-labelledby="{uid}-tab-{i}" hidden={selected !== i} tabindex="0">
      {#if tab.description}<p class="g-desc" style="margin-block-end: 1rem">{labelText(tab.description, adminLang)}</p>{/if}
      <Fields fields={tab.fields} bind:data {path} {schemaPath} />
    </div>
  {/each}
</div>
