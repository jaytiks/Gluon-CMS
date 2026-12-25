<script>
  import { enhance } from '$app/forms';
  import { getAdmin, findCollection } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm } from '../i18n.js';
  import AuthCard from '../AuthCard.svelte';

  let { form } = $props();
  const admin = getAdmin();
  const policy = $derived(findCollection(admin.config, admin.config.admin.user)?.auth?.password ?? { minLength: 12 });
  const result = $derived(form?.action === 'reset' ? form : null);
  /** @param {string} path */
  const errorFor = (path) => {
    const m = result?.errors?.find((/** @type {any} */ e) => e.path === path)?.message;
    return m ? tm(m) : m;
  };
  /** @type {HTMLElement | undefined} */
  let alertEl = $state();
  $effect(() => {
    if (result) alertEl?.focus();
  });
</script>

<AuthCard title={t('resetTitle')}>
  {#if result?.message || result?.errors}
    <div class="g-alert g-alert--error" role="alert" tabindex="-1" bind:this={alertEl}>
      {result.message ? tm(result.message) : t('errorSummaryTitle')}
    </div>
  {/if}
  <form method="POST" action="?/reset" use:enhance>
    <div class="g-field">
      <label class="g-label" for="g-reset-password">{t('newPassword')}</label>
      <p class="g-desc" id="g-reset-password-desc">{t('passwordHint', { min: policy.minLength })}</p>
      <input
        class="g-input"
        id="g-reset-password"
        name="password"
        type="password"
        autocomplete="new-password"
        required
        minlength={policy.minLength}
        aria-describedby="g-reset-password-desc{errorFor('password') ? ' g-reset-password-err' : ''}"
        aria-invalid={errorFor('password') ? 'true' : undefined}
      />
      {#if errorFor('password')}<p class="g-error" id="g-reset-password-err">{errorFor('password')}</p>{/if}
    </div>
    <div class="g-field">
      <label class="g-label" for="g-reset-confirm">{t('confirmPassword')}</label>
      <input
        class="g-input"
        id="g-reset-confirm"
        name="confirm"
        type="password"
        autocomplete="new-password"
        required
        aria-describedby={errorFor('confirm') ? 'g-reset-confirm-err' : undefined}
        aria-invalid={errorFor('confirm') ? 'true' : undefined}
      />
      {#if errorFor('confirm')}<p class="g-error" id="g-reset-confirm-err">{errorFor('confirm')}</p>{/if}
    </div>
    <button class="g-btn g-btn--primary" type="submit">{t('setPassword')}</button>
  </form>
  <p><a href={adminHref(admin.base, 'login')}>{t('backToSignIn')}</a></p>
</AuthCard>
