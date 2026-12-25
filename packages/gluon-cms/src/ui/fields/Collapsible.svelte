<script>
  import { untrack } from 'svelte';
  import { getForm } from '../form-context.js';
  import { namesOf, joinPath, within } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang, t } from '../i18n.js';
  import Fields from './Fields.svelte';

  /** @type {{ field: any, data: any, path: string, schemaPath: string }} */
  let { field, data = $bindable(), path, schemaPath } = $props();
  const form = getForm();
  let open = $state(untrack(() => !field.admin?.initCollapsed));
  const names = $derived([...namesOf(field.fields)].map((n) => joinPath(path, n)));
  const errorCount = $derived(Object.keys(form.errors).filter((p) => names.some((n) => within(p, n))).length);

  $effect(() => {
    void form.reveal.version;
    if (form.reveal.paths.some((p) => names.some((n) => within(p, n)))) open = true;
  });
</script>

<details class="g-collapsible" bind:open>
  <summary>
    {labelText(field.label, adminLang, '')}
    {#if errorCount}<span class="g-badge g-badge--error">{t('tabErrors', { n: errorCount })}</span>{/if}
  </summary>
  {#if field.admin?.description}<p class="g-desc" style="padding: 0 1rem 0.5rem">{labelText(field.admin.description, adminLang)}</p>{/if}
  <Fields fields={field.fields} bind:data {path} {schemaPath} />
</details>
