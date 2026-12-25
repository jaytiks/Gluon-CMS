<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang, t } from '../i18n.js';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, readOnly } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
</script>

<div class="g-field">
  <label class="g-check" for={id}>
    <input
      type="checkbox"
      {id}
      checked={value === true}
      onchange={(e) => {
        value = e.currentTarget.checked;
        form.validate(path, field, value);
      }}
      disabled={readOnly}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={describedBy(field, id, error)}
    />
    <span>
      {labelText(field.label, adminLang, field.name)}
      {#if field.required}<span class="g-req" aria-hidden="true">*</span><span class="g-visually-hidden"> ({t('required')})</span>{/if}
    </span>
  </label>
  {#if field.admin?.description}<p class="g-desc" id="{id}-desc">{labelText(field.admin.description, adminLang)}</p>{/if}
  {#if error}<p class="g-error" id="{id}-err">{error}</p>{/if}
</div>
