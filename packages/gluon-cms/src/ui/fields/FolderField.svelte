<script>
  import { getAdmin, findCollection } from '../context.js';
  import { getForm } from '../form-context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import FieldShell from './FieldShell.svelte';
  import FolderSelect from '../FolderSelect.svelte';

  /** The folder of a file, chosen from a menu. */
  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean }} */
  let { field, value = $bindable(), path, readOnly } = $props();
  const form = getForm();
  const admin = getAdmin();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const slug = $derived(findCollection(admin.config, field.relationTo).folderOf);
</script>

<FieldShell {field} {id} {error}>
  <FolderSelect
    {id}
    {slug}
    bind:value={
      () => value ?? '',
      (v) => {
        value = v || null;
        form.validate(path, field, value);
      }
    }
    disabled={readOnly}
    invalid={Boolean(error)}
    describedBy={describedBy(field, id, error)}
  />
</FieldShell>
