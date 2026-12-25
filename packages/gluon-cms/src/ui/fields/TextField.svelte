<script>
  import { untrack } from 'svelte';
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import { slugify } from '../../admin/shared/labels.js';
  import FieldShell from './FieldShell.svelte';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean, lang?: string, dir?: 'ltr' | 'rtl' }} */
  let { field, value = $bindable(), path, readOnly, lang, dir } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);

  // Slug fields (slugField) follow their source field while creating, until edited by hand.
  const slugFrom = $derived(field.admin?.slugFrom);
  let touched = $state(untrack(() => Boolean(value)));
  $effect(() => {
    if (!slugFrom || touched || readOnly || form.mode !== 'create' || !form.isDefaultLocale) return;
    const source = form.doc[slugFrom];
    value = typeof source === 'string' ? slugify(source) : '';
  });
</script>

<FieldShell {field} {id} {error}>
  <input
    class="g-input"
    {id}
    type={field.type === 'email' ? 'email' : 'text'}
    autocomplete={field.type === 'email' ? 'email' : 'off'}
    spellcheck={field.type === 'email' || slugFrom ? 'false' : undefined}
    value={value ?? ''}
    oninput={(e) => {
      value = e.currentTarget.value === '' ? null : e.currentTarget.value;
      if (slugFrom) touched = e.currentTarget.value !== '';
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
  />
</FieldShell>
