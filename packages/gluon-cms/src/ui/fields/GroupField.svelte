<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang } from '../i18n.js';
  import Fields from './Fields.svelte';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, schemaPath } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
</script>

<fieldset class="g-group" {id} tabindex="-1">
  <legend>{labelText(field.label, adminLang, field.name)}</legend>
  {#if field.admin?.description}<p class="g-desc">{labelText(field.admin.description, adminLang)}</p>{/if}
  {#if error}<p class="g-error">{error}</p>{/if}
  <Fields fields={field.fields} bind:data={value} {path} {schemaPath} />
</fieldset>
