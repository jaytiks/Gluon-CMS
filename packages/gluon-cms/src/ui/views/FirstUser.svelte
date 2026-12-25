<script>
  import { getAdmin, findCollection } from '../context.js';
  import { t } from '../i18n.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import DocumentForm from '../DocumentForm.svelte';
  import AuthCard from '../AuthCard.svelte';

  /**
   * The "create the first account" screen shown on an empty database. `data.setup` says who may
   * use it (see auth/setup.js): 'open' (anyone, development), 'token' (whoever knows
   * GLUON_SETUP_TOKEN) or 'locked' (production: explain how to create the account on the server).
   */
  let { data } = $props();
  const admin = getAdmin();
  const collection = $derived(findCollection(admin.config, data.collection));
  const setup = $derived(data.setup ?? 'open');
</script>

<AuthCard title={t('firstUserTitle')} wide>
  {#if setup === 'locked'}
    <p>{t('firstUserLockedIntro')}</p>
    <p>{t('firstUserLockedCli')}</p>
    <pre class="g-alert g-setup-command"><code>npx gluon create-admin --email you@example.com</code></pre>
    <p>{t('firstUserLockedToken')}</p>
    <p>{t('firstUserLockedThen')} <a href={adminHref(admin.base, 'login')}>{t('signIn')}</a></p>
  {:else}
    <p>{t('firstUserIntro')}</p>
    <DocumentForm
      fields={collection.fields}
      initial={data.doc}
      action="?/firstUser"
      mode="create"
      hideFields={['roles']}
      password={{ minLength: collection.auth.password.minLength, required: true }}
      submitLabel={t('createAccount')}
      compact
    >
      {#snippet extra()}
        {#if setup === 'token'}
          <div class="g-field">
            <label class="g-label" for="g-setup-token">{t('setupToken')}<span class="g-req" aria-hidden="true">*</span></label>
            <p class="g-desc" id="g-setup-token-desc">{t('setupTokenHint')}</p>
            <input
              class="g-input"
              id="g-setup-token"
              name="setupToken"
              type="password"
              autocomplete="off"
              required
              aria-describedby="g-setup-token-desc"
            />
          </div>
        {/if}
      {/snippet}
    </DocumentForm>
  {/if}
</AuthCard>

<style>
  .g-setup-command {
    overflow-x: auto;
    direction: ltr;
    text-align: start;
  }
</style>
