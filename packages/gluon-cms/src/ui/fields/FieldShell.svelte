<script>
  import { labelText } from '../../admin/shared/labels.js';
  import { adminLang, t } from '../i18n.js';

  /**
   * Label, description and error around one input.
   * @type {{ field: any, id: string, error?: string, as?: 'div' | 'fieldset', hideLabel?: boolean, children: import('svelte').Snippet }}
   */
  let { field, id, error, as = 'div', hideLabel = false, children } = $props();
  const label = $derived(labelText(field.label, adminLang, field.name));
</script>

<!-- Inputs carry the `required` attribute, which screen readers announce; a fieldset has no
     such attribute, so it says "required" in hidden text instead. -->
{#snippet required()}
  {#if field.required}<span class="g-req" aria-hidden="true">*</span>{#if as === 'fieldset'}<span class="g-visually-hidden"> ({t('required')})</span>{/if}{/if}
{/snippet}

{#if as === 'fieldset'}
  <div class="g-field">
    <fieldset id={id} tabindex="-1" aria-describedby={[field.admin?.description && `${id}-desc`, error && `${id}-err`].filter(Boolean).join(' ') || undefined}>
      <legend><bdi>{label}</bdi>{@render required()}</legend>
      {#if field.admin?.description}<p class="g-desc" id="{id}-desc"><bdi>{labelText(field.admin.description, adminLang)}</bdi></p>{/if}
      {@render children()}
      {#if error}<p class="g-error" id="{id}-err">{error}</p>{/if}
    </fieldset>
  </div>
{:else}
  <div class="g-field">
    {#if !hideLabel}<label class="g-label" for={id}><bdi>{label}</bdi>{@render required()}</label>{/if}
    {#if field.admin?.description}<p class="g-desc" id="{id}-desc"><bdi>{labelText(field.admin.description, adminLang)}</bdi></p>{/if}
    {@render children()}
    {#if error}<p class="g-error" id="{id}-err">{error}</p>{/if}
  </div>
{/if}
