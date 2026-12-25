<script>
  import { enhance } from '$app/forms';
  import { page } from '$app/state';
  import { getAdmin } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm } from '../i18n.js';
  import AuthCard from '../AuthCard.svelte';

  /** The second sign-in step: a code from the authenticator app, or a recovery code. */
  let { form } = $props();
  const admin = getAdmin();
  let busy = $state(false);
  /** @type {HTMLElement | undefined} */
  let alertEl = $state();
  /** @type {HTMLInputElement | undefined} */
  let input = $state();

  const failed = $derived(form?.action === 'mfa' ? form : null);
  $effect(() => {
    if (failed?.message) alertEl?.focus();
  });
</script>

<AuthCard title={t('mfaTitle')}>
  {#if failed?.message}
    <div class="g-alert g-alert--error" role="alert" tabindex="-1" bind:this={alertEl}>{tm(failed.message)}</div>
  {/if}
  {#if failed?.expired}
    <p><a class="g-btn g-btn--primary" href={adminHref(admin.base, 'login')}>{t('signIn')}</a></p>
  {:else}
    <p id="g-mfa-intro">{t('mfaIntro')}</p>
    <form
      method="POST"
      action="?/mfa"
      use:enhance={() => {
        busy = true;
        return async ({ update }) => {
          await update();
          busy = false;
          input?.focus();
        };
      }}
    >
      <input type="hidden" name="redirect" value={page.url.searchParams.get('redirect') ?? ''} />
      <div class="g-field">
        <label class="g-label" for="g-mfa-code">{t('mfaCodeLabel')}</label>
        <p class="g-desc" id="g-mfa-code-desc">{t('mfaCodeHint')}</p>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="g-input"
          id="g-mfa-code"
          name="code"
          dir="ltr"
          autocomplete="one-time-code"
          autocapitalize="off"
          spellcheck="false"
          required
          maxlength="20"
          autofocus
          aria-describedby="g-mfa-intro g-mfa-code-desc"
          aria-invalid={failed?.message ? 'true' : undefined}
          bind:this={input}
        />
      </div>
      <button class="g-btn g-btn--primary" type="submit" disabled={busy}>{t('verify')}</button>
    </form>
  {/if}
  <p><a href={adminHref(admin.base, 'login')}>{t('backToSignIn')}</a></p>
</AuthCard>
