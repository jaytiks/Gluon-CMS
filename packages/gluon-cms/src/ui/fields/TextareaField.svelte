<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import FieldShell from './FieldShell.svelte';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean, lang?: string, dir?: 'ltr' | 'rtl' }} */
  let { field, value = $bindable(), path, readOnly, lang, dir } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
</script>

<FieldShell {field} {id} {error}>
  <textarea
    class="g-textarea"
    {id}
    rows={field.admin?.rows ?? 4}
    value={value ?? ''}
    oninput={(e) => {
      value = e.currentTarget.value === '' ? null : e.currentTarget.value;
      if (error) form.validate(path, field, value);
    }}
    onchange={() => form.validate(path, field, value)}
    readonly={readOnly}
    required={field.required}
    maxlength={field.maxLength}
    placeholder={field.admin?.placeholder}
    {lang}
    {dir}
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={describedBy(field, id, error)}
  ></textarea>
</FieldShell>
