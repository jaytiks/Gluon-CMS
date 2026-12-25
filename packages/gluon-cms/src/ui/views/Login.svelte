<script>
  import { enhance } from '$app/forms';
  import { page } from '$app/state';
  import { getAdmin } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm } from '../i18n.js';
  import AuthCard from '../AuthCard.svelte';

  let { form } = $props();
  const admin = getAdmin();
  let busy = $state(false);
  /** @type {HTMLElement | undefined} */
  let alertEl = $state();

  const failed = $derived(form?.action === 'login' ? form : null);
  $effect(() => {
    if (failed?.message) alertEl?.focus();
  });
</script>

<AuthCard title={t('signIn')}>
  {#if failed?.message}
    <div class="g-alert g-alert--error" role="alert" tabindex="-1" bind:this={alertEl}>{tm(failed.message)}</div>
  {/if}
  <form
    method="POST"
    action="?/login"
    use:enhance={() => {
      busy = true;
      return async ({ update }) => {
        await update({ reset: false });
        busy = false;
      };
    }}
  >
    <input type="hidden" name="redirect" value={page.url.searchParams.get('redirect') ?? ''} />
    <div class="g-field">
      <label class="g-label" for="g-login-email">{t('email')}</label>
      <input class="g-input" id="g-login-email" name="email" type="email" autocomplete="username" required value={failed?.email ?? ''} />
    </div>
    <div class="g-field">
      <label class="g-label" for="g-login-password">{t('password')}</label>
      <input class="g-input" id="g-login-password" name="password" type="password" autocomplete="current-password" required />
    </div>
    <button class="g-btn g-btn--primary" type="submit" disabled={busy}>{t('signIn')}</button>
  </form>
  <p><a href={adminHref(admin.base, 'forgot-password')}>{t('forgotPassword')}</a></p>
</AuthCard>
