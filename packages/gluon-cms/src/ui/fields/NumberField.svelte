<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import FieldShell from './FieldShell.svelte';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, readOnly } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  /** Shown while the input holds something that is not a number yet (e.g. "-" or "1e"). */
  let text = $state(value === null || value === undefined ? '' : String(value));

  $effect(() => {
    // Follow changes made outside this input (e.g. after saving).
    const v = value === null || value === undefined ? '' : String(value);
    if (Number(text) !== value && !(text === '' && v === '')) text = v;
  });
</script>

<FieldShell {field} {id} {error}>
  <input
    class="g-input"
    {id}
    type="text"
    inputmode={field.integer ? 'numeric' : 'decimal'}
    autocomplete="off"
    value={text}
    oninput={(e) => {
      text = e.currentTarget.value;
      const trimmed = text.trim();
      const n = trimmed === '' ? null : Number(trimmed);
      value = n === null ? null : Number.isFinite(n) ? n : trimmed;
      if (error) form.validate(path, field, value);
    }}
    onchange={() => form.validate(path, field, value)}
    readonly={readOnly}
    required={field.required}
    placeholder={field.admin?.placeholder}
    dir="ltr"
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={describedBy(field, id, error)}
  />
</FieldShell>
