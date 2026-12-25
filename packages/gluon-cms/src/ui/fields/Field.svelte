<script>
  import { getForm } from '../form-context.js';
  import TextField from './TextField.svelte';
  import TextareaField from './TextareaField.svelte';
  import NumberField from './NumberField.svelte';
  import CheckboxField from './CheckboxField.svelte';
  import SelectField from './SelectField.svelte';
  import DateField from './DateField.svelte';
  import GroupField from './GroupField.svelte';
  import ArrayField from './ArrayField.svelte';
  import FolderField from './FolderField.svelte';
  import RelationshipField from './RelationshipField.svelte';
  import RichTextField from './RichTextField.svelte';

  /** One data field: picks the input for its type. */
  /** @type {{ field: any, value: any, path: string, schemaPath: string }} */
  let { field, value = $bindable(), path, schemaPath } = $props();
  const form = getForm();
  const readOnly = $derived(
    form.readOnly || Boolean(field.admin?.readOnly) || form.fieldPermissions[schemaPath]?.write === false
  );
  /** Localized fields are written in the content language and direction. */
  const lang = $derived(field.localized && form.locale ? form.locale.code : undefined);
  const dir = $derived(/** @type {'ltr' | 'rtl' | undefined} */ (field.localized && form.locale ? form.locale.dir : undefined));
  const common = $derived({ field, path, schemaPath, readOnly, lang, dir });
</script>

{#if field.type === 'text' || field.type === 'email'}
  <TextField {...common} bind:value />
{:else if field.type === 'textarea'}
  <TextareaField {...common} bind:value />
{:else if field.type === 'number'}
  <NumberField {...common} bind:value />
{:else if field.type === 'checkbox'}
  <CheckboxField {...common} bind:value />
{:else if field.type === 'select'}
  <SelectField {...common} bind:value />
{:else if field.type === 'date'}
  <DateField {...common} bind:value />
{:else if field.type === 'group'}
  <GroupField {...common} bind:value />
{:else if field.type === 'array' || field.type === 'blocks'}
  <ArrayField {...common} bind:value />
{:else if field.folderField}
  <FolderField {...common} bind:value />
{:else if field.type === 'relationship' || field.type === 'upload'}
  <RelationshipField {...common} bind:value />
{:else if field.type === 'richText'}
  <RichTextField {...common} bind:value />
{/if}
