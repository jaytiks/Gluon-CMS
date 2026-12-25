<script>
  import { enhance } from '$app/forms';
  import { getAdmin } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm } from '../i18n.js';
  import AuthCard from '../AuthCard.svelte';

  let { form } = $props();
  const admin = getAdmin();
  const result = $derived(form?.action === 'forgot' ? form : null);
  /** @type {HTMLElement | undefined} */
  let msgEl = $state();
  $effect(() => {
    if (result) msgEl?.focus();
  });
</script>

<AuthCard title={t('forgotPassword')}>
  {#if result?.sent}
    <div class="g-alert g-alert--success" role="status" tabindex="-1" bind:this={msgEl}>{t('resetSent')}</div>
  {:else}
    {#if result?.message}
      <div class="g-alert g-alert--error" role="alert" tabindex="-1" bind:this={msgEl}>{tm(result.message)}</div>
    {/if}
    <p>{t('forgotIntro')}</p>
    <form method="POST" action="?/forgot" use:enhance>
      <div class="g-field">
        <label class="g-label" for="g-forgot-email">{t('email')}</label>
        <input class="g-input" id="g-forgot-email" name="email" type="email" autocomplete="email" required />
      </div>
      <button class="g-btn g-btn--primary" type="submit">{t('sendResetLink')}</button>
    </form>
  {/if}
  <p><a href={adminHref(admin.base, 'login')}>{t('backToSignIn')}</a></p>
</AuthCard>
