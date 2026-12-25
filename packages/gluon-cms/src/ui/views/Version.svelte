<script>
  import { goto } from '$app/navigation';
  import { getAdmin } from '../context.js';
  import { formatDate, t } from '../i18n.js';
  import { labelForPath } from '../form-utils.js';
  import { notify } from '../state.svelte.js';
  import { historyContext } from '../version-utils.js';
  import LocaleSwitch from '../LocaleSwitch.svelte';
  import ConfirmDialog from '../ConfirmDialog.svelte';

  /** One saved version: what it changed compared with the current document, and Restore. */
  let { data } = $props();
  const admin = getAdmin();
  const ctx = $derived(historyContext(admin, data));
  const version = $derived(data.version);
  let restoreOpen = $state(false);

  /** @param {{ text?: string, rows?: number }} v */
  const show = (v) => (v.rows !== undefined ? t('rowsN', { n: v.rows }) : v.text || '');
</script>

<svelte:head><title>{t('versionFrom', { date: formatDate(version.updatedAt, { time: true }) })} · {ctx.title} · {t('appName')}</title></svelte:head>

<div class="g-page-head">
  <nav class="g-breadcrumb" aria-label="Breadcrumb">
    <a href={ctx.docHref}>{ctx.title}</a> › <a href={ctx.historyHref}>{t('versionHistory')}</a>
  </nav>
  <h1>{t('versionFrom', { date: formatDate(version.updatedAt, { time: true }) })}</h1>
  {#if ctx.locales.length > 1}<LocaleSwitch locales={ctx.locales} current={data.locale} />{/if}
</div>

<div class="g-card">
  <dl class="g-meta">
    <dt>{t('status')}</dt><dd>{ctx.describe(version)}</dd>
    <dt>{t('savedBy')}</dt><dd>{ctx.authorOf(version)}</dd>
  </dl>
</div>

<section aria-labelledby="g-diff-title" style="margin-block-start: 1rem">
  <h2 id="g-diff-title">{t('compareTitle')}</h2>
  {#if data.diff.length === 0}
    <p>{t('noDifferences')}</p>
  {:else}
    <div class="g-table-wrap">
      <table class="g-table g-diff">
        <caption class="g-visually-hidden">{t('compareTitle')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('field')}</th>
            <th scope="col">{t('thisVersion')}</th>
            <th scope="col">{data.target.global || !ctx.drafts ? t('currentVersion') : t('currentDraft')}</th>
          </tr>
        </thead>
        <tbody>
          {#each data.diff as row (row.path)}
            <tr>
              <th scope="row">{labelForPath(ctx.entity.fields, row.path)}</th>
              <td><del>{show(row.before) || t('noValue')}</del></td>
              <td><ins>{show(row.after) || t('noValue')}{row.edited ? ` (${t('edited')})` : ''}</ins></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

{#if data.canRestore}
  <div style="margin-block-start: 1rem">
    <button type="button" class="g-btn g-btn--primary" onclick={() => (restoreOpen = true)}>{t('restoreVersion')}</button>
  </div>
  <ConfirmDialog
    bind:open={restoreOpen}
    title={t('restoreVersion')}
    text={ctx.drafts ? t('restoreConfirmDraft') : t('restoreConfirm')}
    confirmLabel={t('restore')}
    action="?/restore"
    ondone={async (/** @type {any} */ result) => {
      if (result.type === 'success') {
        notify(ctx.drafts ? t('restoredDraft') : t('restored'));
        await goto(ctx.docHref);
      } else {
        notify(result.data?.message ?? t('genericError'), 'error');
      }
    }}
  />
{/if}
