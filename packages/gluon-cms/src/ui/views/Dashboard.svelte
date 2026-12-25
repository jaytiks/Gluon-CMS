<script>
  import { enhance } from '$app/forms';
  import { refreshAll } from '$app/navigation';
  import { getAdmin } from '../context.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { adminHref } from '../../admin/shared/paths.js';
  import { t, tm, adminLang, formatDate } from '../i18n.js';
  import { notify } from '../state.svelte.js';

  // The texts of the "Website" panel: a deploy hook rebuilds the site; with `rebuild.inApp` the
  // app updates its static pages itself.
  const REBUILD_TEXT = {
    button: 'rebuildSite',
    intro: 'rebuildIntro',
    busy: 'rebuilding',
    done: 'rebuildRequested',
    pending: 'rebuildPending',
    last: 'rebuildLast',
    lastFailed: 'rebuildLastFailed'
  };
  const UPDATE_TEXT = {
    button: 'updateSite',
    intro: 'updateIntro',
    busy: 'updatingSite',
    done: 'updateDone',
    pending: 'updatePending',
    last: 'updateLast',
    lastFailed: 'updateLastFailed'
  };

  let { data, form = null } = $props();
  const admin = getAdmin();
  // Null unless rebuilds are configured and this user may request one.
  const rebuild = $derived(data.rebuild);
  let rebuilding = $state(false);
  const text = $derived(rebuild?.inApp ? UPDATE_TEXT : REBUILD_TEXT);
  // Only the in-app way can lack a server able to do it.
  const unavailable = $derived(Boolean(rebuild?.inApp) && !rebuild.connected);
  // Without JavaScript the action's result comes back as `form`.
  const rebuildResult = $derived(form?.action === 'rebuild' ? form : null);
  const collections = $derived(
    admin.config.collections.filter((/** @type {any} */ c) => !c.admin.hidden && admin.permissions?.collections[c.slug]?.read)
  );
  const globals = $derived(
    admin.config.globals.filter((/** @type {any} */ g) => !g.admin.hidden && admin.permissions?.globals[g.slug]?.read)
  );
</script>

<svelte:head><title>{t('dashboard')} · {t('appName')}</title></svelte:head>

<div class="g-page-head"><h1>{t('dashboard')}</h1></div>

{#if rebuild}
  <section class="g-section" aria-labelledby="g-dash-website">
    <h2 id="g-dash-website">{t('website')}</h2>
    {#if rebuildResult}
      <div class="g-alert {rebuildResult.requested ? 'g-alert--success' : 'g-alert--error'}" role="status">
        {rebuildResult.requested ? t(text.done) : tm(rebuildResult.message ?? t('genericError'))}
      </div>
    {/if}
    <ul class="g-directory">
      <li>
        <div class="g-directory-label">
          <p class="g-desc">{t(unavailable ? 'updateUnavailable' : text.intro)}</p>
          {#if rebuild.pending}<p class="g-desc">{t(text.pending, { n: rebuild.pending })}</p>{/if}
          {#if rebuild.last}
            {@const time = formatDate(rebuild.last.at, { time: true })}
            <p class="g-desc">{t(rebuild.last.ok ? text.last : text.lastFailed, { time })}</p>
          {/if}
        </div>
        <form
          method="POST"
          action="?/rebuild"
          use:enhance={() => {
            rebuilding = true;
            return async ({ result }) => {
              rebuilding = false;
              if (result.type === 'success') notify(t(text.done));
              else notify((/** @type {any} */ (result)).data?.message ?? t('genericError'), 'error');
              await refreshAll();
            };
          }}
        >
          <button type="submit" class="g-btn" disabled={rebuilding || unavailable} aria-busy={rebuilding}>
            {t(rebuilding ? text.busy : text.button)}
          </button>
        </form>
      </li>
    </ul>
  </section>
{/if}

{#if collections.length}
  <section class="g-section" aria-labelledby="g-dash-collections">
    <h2 id="g-dash-collections">{t('collections')}</h2>
    <ul class="g-directory">
      {#each collections as c (c.slug)}
        {@const plural = labelText(c.labels.plural, adminLang, c.slug)}
        {@const singular = labelText(c.labels.singular, adminLang, c.slug)}
        <li>
          <div class="g-directory-label">
            <h3>{plural}</h3>
            {#if c.admin.description}<p class="g-desc">{labelText(c.admin.description, adminLang)}</p>{/if}
          </div>
          <div class="g-directory-actions">
            <a class="g-btn g-btn--ghost" href={adminHref(admin.base, 'collections', c.slug)}>
              {t('viewAll')}<span class="g-visually-hidden"> {plural}</span>
            </a>
            {#if admin.permissions?.collections[c.slug]?.create}
              <a class="g-btn" href={adminHref(admin.base, 'collections', c.slug, 'create')}>
                {t('createX', { x: singular })}
              </a>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  </section>
{/if}

{#if globals.length}
  <section class="g-section" aria-labelledby="g-dash-globals">
    <h2 id="g-dash-globals">{t('globals')}</h2>
    <ul class="g-directory">
      {#each globals as g (g.slug)}
        {@const label = labelText(g.label, adminLang, g.slug)}
        <li>
          <div class="g-directory-label">
            <h3>{label}</h3>
            {#if g.admin.description}<p class="g-desc">{labelText(g.admin.description, adminLang)}</p>{/if}
          </div>
          <a class="g-btn" href={adminHref(admin.base, 'globals', g.slug)}>
            {t('edit')}<span class="g-visually-hidden"> {label}</span>
          </a>
        </li>
      {/each}
    </ul>
  </section>
{/if}
