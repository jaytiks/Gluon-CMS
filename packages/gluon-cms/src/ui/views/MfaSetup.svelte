<script>
  import { enhance } from '$app/forms';
  import { getAdmin } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm } from '../i18n.js';
  import { notify } from '../state.svelte.js';
  import RecoveryCodes from '../RecoveryCodes.svelte';

  /**
   * Setting up two-factor authentication: a new secret (link and setup key), confirmed with a
   * code, then the recovery codes, shown once.
   */
  let { data, form } = $props();
  const admin = getAdmin();
  const codes = $derived(form?.action === 'mfaEnable' && form.recoveryCodes ? form.recoveryCodes : null);
  const enableFailed = $derived(form?.action === 'mfaEnable' && !form.recoveryCodes ? form : null);
  const codeError = $derived.by(() => {
    const m = enableFailed?.errors?.find((/** @type {any} */ e) => e.path === 'code')?.message ?? enableFailed?.message;
    return m ? tm(m) : null;
  });
  const otherError = $derived(form?.action === 'mfaSetup' && form.message ? tm(form.message) : null);
  /** The setup key in groups of four, easier to type. */
  const groupedKey = $derived(data.setup?.secret.match(/.{1,4}/g)?.join(' ') ?? '');
  let busy = $state(false);
  /** @type {HTMLInputElement | undefined} */
  let codeInput = $state();
  $effect(() => {
    if (codeError) codeInput?.focus();
  });
</script>

<svelte:head><title>{t('setUpTwoFactor')} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  {#if !data.mfaSetupRequired}
    <nav class="g-breadcrumb" aria-label="Breadcrumb"><a href={adminHref(admin.base, 'account')}>{t('account')}</a></nav>
  {/if}
  <h1>{t('setUpTwoFactor')}</h1>
</div>

<section class="g-section g-card" aria-labelledby="g-mfa-setup-title" style="max-inline-size: 40rem">
  <h2 id="g-mfa-setup-title" class="g-visually-hidden">{t('twoFactor')}</h2>
  {#if codes}
    <RecoveryCodes {codes} />
    <p style="margin-block-start: 1rem">
      <a class="g-btn g-btn--primary" href={data.mfaSetupRequired ? admin.base : adminHref(admin.base, 'account')}>{t('recoveryCodesDone')}</a>
    </p>
  {:else if data.mfa.enabled}
    <p>{t('twoFactorOn')}</p>
    <p style="margin-block-start: 0.75rem"><a href={adminHref(admin.base, 'account')}>{t('account')}</a></p>
  {:else}
    {#if data.mfaSetupRequired}
      <div class="g-alert g-alert--error" role="status" style="margin-block-end: 1rem">{t('twoFactorRequired')}</div>
    {/if}
    {#if otherError}
      <div class="g-alert g-alert--error" role="alert" style="margin-block-end: 1rem">{otherError}</div>
    {/if}
    <p>{t('twoFactorIntro')}</p>
    {#if !data.setup}
      <form method="POST" action="?/mfaSetup" use:enhance style="margin-block-start: 1rem">
        <button class="g-btn g-btn--primary" type="submit">{t('twoFactorStart')}</button>
      </form>
    {:else}
      <ol class="g-steps" style="margin-block-start: 1rem">
        <li>
          <h2>{t('twoFactorStep1')}</h2>
          <p class="g-desc">{t('twoFactorStep1Hint')}</p>
          <p style="margin-block: 0.5rem"><a href={data.setup.uri}>{t('twoFactorOpenApp')}</a></p>
          <p class="g-label">{t('twoFactorKey')}</p>
          <code class="g-key" dir="ltr">{groupedKey}</code>
        </li>
        <li>
          <h2>{t('twoFactorStep2')}</h2>
          <form
            method="POST"
            action="?/mfaEnable"
            class="g-fields"
            style="max-inline-size: 20rem"
            use:enhance={() => {
              busy = true;
              return async ({ result, update }) => {
                await update();
                busy = false;
                if (result.type === 'success') notify(t('twoFactorTurnedOn'));
              };
            }}
          >
            <div class="g-field">
              <label class="g-label" for="g-mfa-enable-code">{t('authCode')}</label>
              <p class="g-desc" id="g-mfa-enable-code-desc">{t('authCodeHint')}</p>
              <input
                class="g-input"
                id="g-mfa-enable-code"
                name="code"
                dir="ltr"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="10"
                required
                aria-describedby="g-mfa-enable-code-desc{codeError ? ' g-mfa-enable-code-err' : ''}"
                aria-invalid={codeError ? 'true' : undefined}
                bind:this={codeInput}
              />
              {#if codeError}<p class="g-error" id="g-mfa-enable-code-err">{codeError}</p>{/if}
            </div>
            <div><button class="g-btn g-btn--primary" type="submit" disabled={busy}>{t('verifyAndTurnOn')}</button></div>
          </form>
        </li>
      </ol>
      <form method="POST" action="?/mfaSetup" use:enhance style="margin-block-start: 1.5rem">
        <button class="g-btn g-btn--small" type="submit">{t('twoFactorRestart')}</button>
      </form>
    {/if}
  {/if}
</section>
