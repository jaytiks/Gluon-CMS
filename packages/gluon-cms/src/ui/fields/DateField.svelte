<script>
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import FieldShell from './FieldShell.svelte';

  /**
   * Dates are stored as ISO-8601 UTC. `admin.date.pickerAppearance`:
   * - dayOnly (default): a calendar date, stored at 00:00 UTC
   * - dayAndTime: shown and entered in the editor's local time
   * - timeOnly: a time of day, stored on 1970-01-01 UTC
   */
  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, readOnly } = $props();
  const form = getForm();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const appearance = $derived(field.admin?.date?.pickerAppearance ?? 'dayOnly');
  const type = $derived(appearance === 'dayAndTime' ? 'datetime-local' : appearance === 'timeOnly' ? 'time' : 'date');

  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

  const display = $derived.by(() => {
    if (typeof value !== 'string' || !value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    if (appearance === 'dayAndTime') {
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    if (appearance === 'timeOnly') return d.toISOString().slice(11, 16);
    return d.toISOString().slice(0, 10);
  });

  /** @param {string} input */
  function toISO(input) {
    if (!input) return null;
    if (appearance === 'dayAndTime') {
      const d = new Date(input);
      return Number.isNaN(d.getTime()) ? input : d.toISOString();
    }
    if (appearance === 'timeOnly') return `1970-01-01T${input}:00.000Z`;
    return `${input}T00:00:00.000Z`;
  }
</script>

<FieldShell {field} {id} {error}>
  <input
    class="g-input"
    {id}
    {type}
    value={display}
    onchange={(e) => {
      value = toISO(e.currentTarget.value);
      form.validate(path, field, value);
    }}
    readonly={readOnly}
    required={field.required}
    dir="ltr"
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={describedBy(field, id, error)}
  />
</FieldShell>
