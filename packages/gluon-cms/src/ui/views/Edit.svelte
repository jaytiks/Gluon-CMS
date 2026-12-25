<script>
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import { goto, refreshAll } from '$app/navigation';
  import { getAdmin, findCollection, findGlobal } from '../context.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { adminLang, formatDate, t } from '../i18n.js';
  import { notify } from '../state.svelte.js';
  import DocumentForm from '../DocumentForm.svelte';
  import LocaleSwitch from '../LocaleSwitch.svelte';
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import LivePreview from '../LivePreview.svelte';
  import Icon from '../Icon.svelte';

  /** Edit view for a collection document (new or existing) or a global. */
  let { data } = $props();
  const admin = getAdmin();
  // This view is re-created for each document (see Admin.svelte), so these are read once.
  const isGlobal = $derived(data.view === 'global');
  const entity = $derived(isGlobal ? findGlobal(admin.config, data.global) : findCollection(admin.config, data.collection));
  const singular = $derived(isGlobal ? labelText(entity.label, adminLang, entity.slug) : labelText(entity.labels.singular, adminLang, entity.slug));
  const plural = $derived(isGlobal ? '' : labelText(entity.labels.plural, adminLang, entity.slug));
  const creating = $derived(!isGlobal && data.id === null);
  const locales = $derived(admin.config.localization?.locales ?? []);
  const locale = $derived(locales.find((/** @type {any} */ l) => l.code === data.locale) ?? null);
  const isDefaultLocale = $derived(!locale || locale.code === admin.config.localization?.defaultLocale);
  const versions = $derived(entity.versions);
  const drafts = $derived(versions?.drafts ? { autosave: versions.autosave } : null);
  const historyHref = $derived(
    !data.canReadVersions || creating
      ? null
      : (isGlobal ? adminHref(admin.base, 'globals', entity.slug, 'versions') : adminHref(admin.base, 'collections', entity.slug, data.id, 'versions')) +
          (locale && !isDefaultLocale ? `?locale=${locale.code}` : '')
  );
  let previewOpen = $state(false);
  /** @type {LivePreview | undefined} */
  let preview = $state();
  const autosaveEvery = $derived(versions?.autosave ?? (previewOpen && data.preview ? data.preview.interval : null));

  const titleField = $derived(isGlobal ? null : entity.admin.useAsTitle);
  /** @param {any} doc */
  const titleOf = (doc) => {
    if (isGlobal) return singular;
    if (creating) return t('createX', { x: singular });
    const v = titleField && titleField !== 'id' ? doc?.[titleField] : doc?.id;
    return typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : t('untitled');
  };
  let title = $state(untrack(() => titleOf(data.doc)));
  let meta = $state(untrack(() => ({ id: data.doc?.id, createdAt: data.doc?.createdAt, updatedAt: data.doc?.updatedAt })));
  let deleteOpen = $state(false);
  /** Delete moves the document to the trash, where it can be restored. */
  const trashes = $derived(!isGlobal && Boolean(entity.trash));
  const deleteTitle = $derived(t(trashes ? 'moveXToTrash' : 'deleteX', { x: singular.toLowerCase() }));
  let mfaResetOpen = $state(false);
  const listHref = $derived(isGlobal ? null : adminHref(admin.base, 'collections', entity.slug));
  /** The folder the file is in, as last saved: the list opens there. */
  let folder = $state(untrack(() => data.doc?.folder ?? null));
  const listQuery = $derived.by(() => {
    const params = new URLSearchParams(localeQuery);
    if (!isGlobal && entity.upload?.folders && folder) params.set('folder', folder);
    return params.size ? `?${params}` : '';
  });
  const localeQuery = $derived(locale && !isDefaultLocale ? `?locale=${locale.code}` : '');

  /** @param {any} result */
  async function onSaved(result) {
    if (result?.created) {
      notify(drafts && result.intent !== 'publish' ? t('createdDraft', { x: singular }) : t('created', { x: singular }));
      await goto(adminHref(admin.base, 'collections', entity.slug, result.id) + localeQuery);
      return;
    }
    title = titleOf(result?.doc);
    folder = result?.doc?.folder ?? null;
    meta = { id: result?.doc?.id, createdAt: result?.doc?.createdAt, updatedAt: result?.doc?.updatedAt };
    notify(!drafts ? t('saved') : result?.intent === 'schedule' ? t('scheduled') : result?.intent === 'publishAll' ? t('publishedAll') : result?.intent === 'publish' ? t('published') : t('draftSaved'));
    preview?.refresh();
  }

  /** The editor dropped their changes for the latest version. @param {any} doc */
  function onReloaded(doc) {
    title = titleOf(doc);
    folder = doc.folder ?? null;
    meta = { id: doc.id, createdAt: doc.createdAt, updatedAt: doc.updatedAt };
    preview?.refresh();
    notify(t('conflictLoaded'));
  }

  const account = $derived(data.account);
</script>

<svelte:head><title>{title} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  {#if listHref}
    <nav class="g-breadcrumb" aria-label="Breadcrumb"><a href={listHref + listQuery}>{plural}</a></nav>
  {/if}
  <h1>{title}</h1>
  {#if locales.length > 1}
    <LocaleSwitch {locales} current={data.locale} />
  {/if}
  {#if data.preview?.url && !creating}
    <button type="button" class="g-btn" aria-pressed={previewOpen} onclick={() => (previewOpen = !previewOpen)}>
      <Icon name="eye" />{previewOpen ? t('closePreview') : t('livePreview')}
    </button>
  {/if}
</div>

<div class={previewOpen ? 'g-with-preview' : ''}>
<div class="g-with-preview-form">

<DocumentForm
  fields={entity.fields}
  initial={data.doc}
  action="?/save"
  mode={creating ? 'create' : 'update'}
  {locale}
  {isDefaultLocale}
  readOnly={!data.docPermissions.update}
  fieldPermissions={data.fieldPermissions}
  password={!isGlobal && entity.auth && data.docPermissions.update
    ? { minLength: entity.auth.password.minLength, required: creating }
    : null}
  ownAccount={Boolean(entity.auth) && !creating && data.id === admin.user?.id}
  {onSaved}
  related={data.related ?? {}}
  upload={!isGlobal && entity.upload ? { slug: entity.slug, ...entity.upload } : null}
  {drafts}
  publication={data.publication ?? null}
  schedule={data.schedule ?? null}
  {autosaveEvery}
  onAutosaved={() => preview?.refresh()}
  {onReloaded}
  compact={previewOpen}
>
  {#snippet side()}
    {#if !creating && meta.updatedAt}
      <div class="g-card">
        <h2 class="g-visually-hidden">{t('documentInfo')}</h2>
        <dl class="g-meta">
          {#if !isGlobal}<dt>{t('id')}</dt><dd dir="ltr">{meta.id}</dd>{/if}
          {#if meta.createdAt}<dt>{t('createdAt')}</dt><dd>{formatDate(meta.createdAt, { time: true })}</dd>{/if}
          <dt>{t('updatedAt')}</dt><dd>{formatDate(meta.updatedAt, { time: true })}</dd>
        </dl>
        {#if historyHref}<p><a href={historyHref}>{t('versionHistory')}</a></p>{/if}
      </div>
    {:else if historyHref}
      <div class="g-card"><a href={historyHref}>{t('versionHistory')}</a></div>
    {/if}
    {#if account}
      <section class="g-card" aria-labelledby="g-account-security">
        <h2 id="g-account-security">{t('accountSecurity')}</h2>
        <p>{account.locked ? t('locked', { time: formatDate(account.lockUntil, { time: true }) }) : t('notLocked')}</p>
        <p>{t('sessions', { n: account.sessions })}</p>
        {#if account.mfa}<p>{account.mfa.enabled ? t('twoFactorOn') : t('twoFactorOff')}</p>{/if}
      </section>
    {/if}
  {/snippet}
</DocumentForm>
</div>
{#if previewOpen && data.preview?.url}
  <LivePreview bind:this={preview} url={data.preview.url} breakpoints={data.preview.breakpoints} locale={data.locale} onclose={() => (previewOpen = false)} />
{/if}
</div>

{#if account}
  <div class="g-actions" style="margin-block-start: 1rem">
    {#if account.locked}
      <form
        method="POST"
        action="?/unlock"
        use:enhance={() => async ({ result }) => {
          if (result.type === 'success') {
            notify(t('unlocked'));
            await refreshAll();
          } else notify((/** @type {any} */ (result)).data?.message ?? t('genericError'), 'error');
        }}
      >
        <button type="submit" class="g-btn">{t('unlock')}</button>
      </form>
    {/if}
    {#if account.sessions > (account.self ? 1 : 0)}
      <form
        method="POST"
        action="?/revokeSessions"
        use:enhance={() => async ({ result }) => {
          if (result.type === 'success') {
            notify(t('sessionsEnded', { n: (/** @type {any} */ (result)).data?.ended ?? 0 }));
            await refreshAll();
          } else notify((/** @type {any} */ (result)).data?.message ?? t('genericError'), 'error');
        }}
      >
        <button type="submit" class="g-btn">{account.self ? t('signOutOthers') : t('signOutEverywhere')}</button>
      </form>
    {/if}
    {#if account.mfa?.canReset}
      <button type="button" class="g-btn g-btn--danger" onclick={() => (mfaResetOpen = true)}>{t('resetTwoFactor')}</button>
    {/if}
  </div>
  {#if account.mfa?.canReset}
    <ConfirmDialog
      bind:open={mfaResetOpen}
      title={t('resetTwoFactor')}
      text={t('resetTwoFactorConfirm', { title })}
      confirmLabel={t('resetTwoFactor')}
      action="?/mfaReset"
      ondone={async (/** @type {any} */ result) => {
        if (result.type === 'success') {
          notify(t('twoFactorReset'));
          await refreshAll();
        } else notify(result.data?.message ?? t('genericError'), 'error');
      }}
    />
  {/if}
{/if}

{#if !creating && !isGlobal && data.docPermissions.delete}
  <div style="margin-block-start: 1rem">
    <button type="button" class="g-btn g-btn--danger" onclick={() => (deleteOpen = true)}>{trashes ? t('moveToTrash') : deleteTitle}</button>
  </div>
  <ConfirmDialog
    bind:open={deleteOpen}
    title={deleteTitle}
    text={t(trashes ? 'moveToTrashConfirm' : 'deleteConfirm', { title })}
    confirmLabel={t(trashes ? 'moveToTrash' : 'delete')}
    action="?/delete"
    ondone={async (/** @type {any} */ result) => {
      if (result.type === 'success') {
        notify(t(result.data?.trashed ? 'movedToTrash' : 'deleted', { x: singular }));
        await goto((result.data?.list ?? listHref) + listQuery);
      } else if (result.type === 'redirect') {
        await goto(result.location);
      } else {
        notify(result.data?.message ?? t('genericError'), 'error');
      }
    }}
  />
{/if}
