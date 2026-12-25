<script>
  import { enhance } from '$app/forms';
  import { refreshAll } from '$app/navigation';
  import { getAdmin, findCollection } from '../context.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { formatDate, t, tm } from '../i18n.js';
  import { notify } from '../state.svelte.js';
  import RecoveryCodes from '../RecoveryCodes.svelte';

  /** The signed-in user's own page: profile link, sessions and API keys. */
  let { data, form } = $props();
  const admin = getAdmin();
  const collection = $derived(findCollection(admin.config, data.collection));
  const created = $derived(form?.action === 'createApiKey' ? form.apiKey : null);
  const keyError = $derived(form?.action === 'createApiKey' && form.message ? tm(form.message) : null);
  const newCodes = $derived(form?.action === 'mfaRecoveryCodes' && form.recoveryCodes ? form.recoveryCodes : null);
  /** @param {string} action @param {string} path */
  const mfaError = (action, path) => {
    if (form?.action !== action) return null;
    const m = form.errors?.find((/** @type {any} */ e) => e.path === path)?.message ?? (path === 'code' ? form.message : null);
    return m ? tm(m) : null;
  };
  /** @type {HTMLElement | undefined} */
  let createdEl = $state();
  $effect(() => {
    if (created) createdEl?.focus();
  });
</script>

<svelte:head><title>{t('account')} · {t('appName')}</title></svelte:head>

<div class="g-page-head"><h1>{t('account')}</h1></div>

<section class="g-section g-card" aria-labelledby="g-acc-profile">
  <h2 id="g-acc-profile">{admin.user?.title || admin.user?.email}</h2>
  <p>{t('signedInAs', { x: admin.user?.email ?? '' })}</p>
  <p style="margin-block-start: 0.75rem">
    <a class="g-btn g-btn--small" href={adminHref(admin.base, 'collections', data.collection, admin.user?.id)}>{t('editProfile')}</a>
  </p>
</section>

<section class="g-section g-card" aria-labelledby="g-acc-sessions">
  <h2 id="g-acc-sessions">{t('accountSecurity')}</h2>
  {#if data.sessions !== null}<p>{t('sessions', { n: data.sessions })}</p>{/if}
  {#if data.sessions > 1}
    <form
      method="POST"
      action="?/revokeSessions"
      style="margin-block-start: 0.75rem"
      use:enhance={() => async ({ result }) => {
        if (result.type === 'success') {
          notify(t('sessionsEnded', { n: (/** @type {any} */ (result)).data?.ended ?? 0 }));
          await refreshAll();
        } else notify(t('genericError'), 'error');
      }}
    >
      <button class="g-btn g-btn--small" type="submit">{t('signOutOthers')}</button>
    </form>
  {/if}
</section>

{#if data.mfa?.available}
  <section class="g-section g-card" aria-labelledby="g-acc-mfa">
    <h2 id="g-acc-mfa">{t('twoFactor')}</h2>
    {#if data.mfa.enabled}
      <p>{t('twoFactorOn')}</p>
      <p>{t('recoveryCodesLeft', { n: data.mfa.recoveryCodesLeft })}</p>
      {#if newCodes}
        <div style="margin-block: 1rem"><RecoveryCodes codes={newCodes} /></div>
      {/if}
      {#if data.canManageMfa}
        <div>
          <form
            method="POST"
            action="?/mfaRecoveryCodes"
            class="g-fields"
            style="max-inline-size: 28rem; margin-block-start: 1rem"
            use:enhance
          >
            <h3>{t('newRecoveryCodes')}</h3>
            <div class="g-field">
              <label class="g-label" for="g-mfa-rc-code">{t('authCode')}</label>
              <p class="g-desc" id="g-mfa-rc-desc">{t('newRecoveryCodesHint')}</p>
              <input
                class="g-input"
                id="g-mfa-rc-code"
                name="code"
                dir="ltr"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="10"
                required
                aria-describedby="g-mfa-rc-desc{mfaError('mfaRecoveryCodes', 'code') ? ' g-mfa-rc-err' : ''}"
                aria-invalid={mfaError('mfaRecoveryCodes', 'code') ? 'true' : undefined}
              />
              {#if mfaError('mfaRecoveryCodes', 'code')}<p class="g-error" id="g-mfa-rc-err">{mfaError('mfaRecoveryCodes', 'code')}</p>{/if}
            </div>
            <div><button class="g-btn" type="submit">{t('newRecoveryCodes')}</button></div>
          </form>

          <form
            method="POST"
            action="?/mfaDisable"
            class="g-fields"
            style="max-inline-size: 28rem; margin-block-start: 1.5rem"
            use:enhance={() => async ({ result, update }) => {
              if (result.type === 'success') notify(t('twoFactorTurnedOff'));
              await update();
            }}
          >
            <h3>{t('turnOffTwoFactor')}</h3>
            <p class="g-desc">{t('turnOffTwoFactorHint')}</p>
            <div class="g-field">
              <label class="g-label" for="g-mfa-off-password">{t('password')}</label>
              <input
                class="g-input"
                id="g-mfa-off-password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
                aria-describedby={mfaError('mfaDisable', 'password') ? 'g-mfa-off-password-err' : undefined}
                aria-invalid={mfaError('mfaDisable', 'password') ? 'true' : undefined}
              />
              {#if mfaError('mfaDisable', 'password')}<p class="g-error" id="g-mfa-off-password-err">{mfaError('mfaDisable', 'password')}</p>{/if}
            </div>
            <div class="g-field">
              <label class="g-label" for="g-mfa-off-code">{t('authCode')}</label>
              <input
                class="g-input"
                id="g-mfa-off-code"
                name="code"
                dir="ltr"
                autocomplete="one-time-code"
                autocapitalize="off"
                spellcheck="false"
                maxlength="20"
                required
                aria-describedby={mfaError('mfaDisable', 'code') ? 'g-mfa-off-code-err' : undefined}
                aria-invalid={mfaError('mfaDisable', 'code') ? 'true' : undefined}
              />
              {#if mfaError('mfaDisable', 'code')}<p class="g-error" id="g-mfa-off-code-err">{mfaError('mfaDisable', 'code')}</p>{/if}
            </div>
            <div><button class="g-btn g-btn--danger" type="submit">{t('turnOffTwoFactor')}</button></div>
          </form>
        </div>
      {:else}
        <p class="g-desc">{t('twoFactorManageFromBrowser')}</p>
      {/if}
    {:else}
      <p>{t('twoFactorOff')}</p>
      <p class="g-desc">{t('twoFactorIntro')}</p>
      <p style="margin-block-start: 0.75rem">
        <a class="g-btn g-btn--small" href={adminHref(admin.base, 'account', 'two-factor')}>{t('setUpTwoFactor')}</a>
      </p>
    {/if}
  </section>
{/if}

{#if data.apiKeys}
  <section class="g-section g-card" aria-labelledby="g-acc-keys">
    <h2 id="g-acc-keys">{t('apiKeys')}</h2>
    <p class="g-desc">{t('apiKeysIntro', { collection: collection.slug })}</p>

    {#if created}
      <div class="g-alert g-alert--success" tabindex="-1" bind:this={createdEl} style="margin-block: 1rem">
        <p>{t('apiKeyCreated')}</p>
        <code class="g-key">{created.key}</code>
      </div>
    {/if}

    {#if data.apiKeys.length}
      <div class="g-table-wrap" style="margin-block: 1rem">
        <table class="g-table">
          <caption class="g-visually-hidden">{t('apiKeys')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('apiKeyName')}</th>
              <th scope="col">{t('prefix')}</th>
              <th scope="col">{t('createdAt')}</th>
              <th scope="col">{t('lastUsed')}</th>
              <td></td>
            </tr>
          </thead>
          <tbody>
            {#each data.apiKeys as key (key.id)}
              <tr>
                <th scope="row">{key.name}</th>
                <td dir="ltr"><code>{key.prefix}…</code></td>
                <td>{formatDate(key.createdAt, { time: true })}</td>
                <td>{key.lastUsedAt ? formatDate(key.lastUsedAt, { time: true }) : t('never')}</td>
                <td>
                  <form
                    method="POST"
                    action="?/revokeApiKey"
                    use:enhance={() => async ({ result, update }) => {
                      if (result.type === 'success') notify(t('revoked'));
                      await update();
                    }}
                  >
                    <input type="hidden" name="id" value={key.id} />
                    <button type="submit" class="g-btn g-btn--small g-btn--danger">{t('revoke')}<span class="g-visually-hidden"> {key.name}</span></button>
                  </form>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p style="margin-block: 1rem">{t('noApiKeys')}</p>
    {/if}

    <form method="POST" action="?/createApiKey" use:enhance class="g-fields" style="max-inline-size: 28rem">
      <div class="g-field">
        <label class="g-label" for="g-key-name">{t('apiKeyName')}</label>
        <p class="g-desc" id="g-key-name-desc">{t('apiKeyNameHint')}</p>
        <input class="g-input" id="g-key-name" name="name" required maxlength="100" aria-describedby="g-key-name-desc{keyError ? ' g-key-name-err' : ''}" aria-invalid={keyError ? 'true' : undefined} />
        {#if keyError}<p class="g-error" id="g-key-name-err">{keyError}</p>{/if}
      </div>
      <div><button class="g-btn" type="submit">{t('createApiKey')}</button></div>
    </form>
  </section>
{/if}
