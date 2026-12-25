<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang } from '../i18n.js';
  import FieldShell from './FieldShell.svelte';

  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, readOnly } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const options = $derived(field.options.map((/** @type {any} */ o) => ({ value: o.value, label: labelText(o.label, adminLang, o.value) })));

  /** @param {string} option @param {boolean} on */
  function toggle(option, on) {
    const list = Array.isArray(value) ? value : [];
    value = on ? [...list.filter((v) => v !== option), option] : list.filter((v) => v !== option);
    form.validate(path, field, value);
  }
</script>

{#if field.hasMany}
  <FieldShell {field} {id} {error} as="fieldset">
    <div class="g-checks">
      {#each options as o, i (o.value)}
        <label class="g-check" for="{id}-{i}">
          <input
            type="checkbox"
            id="{id}-{i}"
            checked={Array.isArray(value) && value.includes(o.value)}
            onchange={(e) => toggle(o.value, e.currentTarget.checked)}
            disabled={readOnly}
          />
          <span>{o.label}</span>
        </label>
      {/each}
    </div>
  </FieldShell>
{:else}
  <FieldShell {field} {id} {error}>
    <select
      class="g-select"
      {id}
      value={value ?? ''}
      onchange={(e) => {
        value = e.currentTarget.value === '' ? null : e.currentTarget.value;
        form.validate(path, field, value);
      }}
      disabled={readOnly}
      required={field.required}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={describedBy(field, id, error)}
    >
      <option value="">—</option>
      {#each options as o (o.value)}
        <option value={o.value}>{o.label}</option>
      {/each}
    </select>
  </FieldShell>
{/if}
