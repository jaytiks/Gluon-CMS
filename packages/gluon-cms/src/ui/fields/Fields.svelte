<script>
  import { getForm } from '../form-context.js';
  import { evaluateCondition } from '../../admin/shared/conditions.js';
  import { joinPath } from '../form-utils.js';
  import Field from './Field.svelte';
  import Collapsible from './Collapsible.svelte';
  import Tabs from './Tabs.svelte';
  import Fields from './Fields.svelte';

  /**
   * Renders a list of fields bound to one object (`data`).
   * @type {{ fields: any[], data: Record<string, any>, path: string, schemaPath: string, inRow?: boolean }}
   */
  let { fields, data = $bindable(), path, schemaPath, inRow = false } = $props();
  const form = getForm();

  /** @param {any} f */
  function shown(f) {
    if (f.system || f.admin?.hidden) return false;
    if (f.name && form.fieldPermissions[joinPath(schemaPath, f.name)]?.read === false) return false;
    return evaluateCondition(f.admin?.condition, data);
  }
</script>

<div class={inRow ? 'g-row' : 'g-fields'}>
  {#each fields as f, i (f.name ?? `${f.type}-${i}`)}
    {#if shown(f)}
      <div style:flex-basis={inRow && f.admin?.width ? `calc(${f.admin.width} - 1rem)` : null} style:flex-grow={inRow && f.admin?.width ? 1 : null}>
        {#if f.type === 'row'}
          <Fields fields={f.fields} bind:data {path} {schemaPath} inRow />
        {:else if f.type === 'collapsible'}
          <Collapsible field={f} bind:data {path} {schemaPath} />
        {:else if f.type === 'tabs'}
          <Tabs field={f} bind:data {path} {schemaPath} />
        {:else}
          <Field field={f} bind:value={data[f.name]} path={joinPath(path, f.name)} schemaPath={joinPath(schemaPath, f.name)} />
        {/if}
      </div>
    {/if}
  {/each}
</div>
