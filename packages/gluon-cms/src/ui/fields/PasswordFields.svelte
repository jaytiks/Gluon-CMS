<script>
  import { untrack } from 'svelte';
  import { fieldId } from '../state.svelte.js';
  import { t } from '../i18n.js';

  /**
   * Password and confirmation for auth collections. When editing an existing account the fields
   * stay closed until "Change password" is pressed.
   * @type {{ password: string, confirm: string, minLength: number, required: boolean, errors: { password?: string, confirm?: string }, readOnly: boolean }}
   */
  let { password = $bindable(), confirm = $bindable(), minLength, required, errors, readOnly } = $props();
  let open = $state(untrack(() => required || Boolean(errors.password)));
  const pid = fieldId('password');
  const cid = fieldId('confirm');

  $effect(() => {
    if (errors.password || errors.confirm) open = true;
  });
</script>

{#if !readOnly}
  <fieldset class="g-group">
    <legend>{t('password')}</legend>
    {#if !open}
      <button type="button" class="g-btn g-btn--small" onclick={() => (open = true)}>{t('changePassword')}</button>
    {:else}
      <div class="g-fields">
        <div class="g-field">
          <label class="g-label" for={pid}>
            {required ? t('password') : t('newPassword')}
            {#if required}<span class="g-req" aria-hidden="true">*</span>{/if}
          </label>
          <p class="g-desc" id="{pid}-desc">{t('passwordHint', { min: minLength })}</p>
          <input
            class="g-input"
            id={pid}
            type="password"
            autocomplete="new-password"
            bind:value={password}
            {required}
            aria-invalid={errors.password ? 'true' : undefined}
            aria-describedby="{pid}-desc{errors.password ? ` ${pid}-err` : ''}"
          />
          {#if errors.password}<p class="g-error" id="{pid}-err">{errors.password}</p>{/if}
        </div>
        <div class="g-field">
          <label class="g-label" for={cid}>
            {t('confirmPassword')}
            {#if required}<span class="g-req" aria-hidden="true">*</span>{/if}
          </label>
          <input
            class="g-input"
            id={cid}
            type="password"
            autocomplete="new-password"
            bind:value={confirm}
            {required}
            aria-invalid={errors.confirm ? 'true' : undefined}
            aria-describedby={errors.confirm ? `${cid}-err` : undefined}
          />
          {#if errors.confirm}<p class="g-error" id="{cid}-err">{errors.confirm}</p>{/if}
        </div>
        {#if !required}
          <button
            type="button"
            class="g-btn g-btn--small g-btn--ghost"
            onclick={() => {
              open = false;
              password = '';
              confirm = '';
            }}>{t('keepPassword')}</button
          >
        {/if}
      </div>
    {/if}
  </fieldset>
{/if}
