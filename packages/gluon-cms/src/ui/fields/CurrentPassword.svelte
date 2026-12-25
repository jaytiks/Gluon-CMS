<script>
  import { fieldId } from '../state.svelte.js';
  import { t } from '../i18n.js';

  /**
   * Your current password, asked for when you change your own password or email address.
   * @type {{ value: string, error?: string }}
   */
  let { value = $bindable(), error } = $props();
  const id = fieldId('currentPassword');
</script>

<div class="g-field">
  <label class="g-label" for={id}>{t('currentPassword')}<span class="g-req" aria-hidden="true">*</span></label>
  <p class="g-desc" id="{id}-desc">{t('currentPasswordHint')}</p>
  <input
    class="g-input"
    {id}
    type="password"
    autocomplete="current-password"
    bind:value
    required
    aria-invalid={error ? 'true' : undefined}
    aria-describedby="{id}-desc{error ? ` ${id}-err` : ''}"
  />
  {#if error}<p class="g-error" id="{id}-err">{error}</p>{/if}
</div>
