<script>
  import './admin.css';
  import { onMount, untrack } from 'svelte';
  import { setAdmin } from './context.js';
  import { status, dismiss } from './state.svelte.js';
  import { adminDir, adminLang, setAdminLanguage, t } from './i18n.js';
  import Shell from './Shell.svelte';
  import Login from './views/Login.svelte';
  import Forgot from './views/Forgot.svelte';
  import Reset from './views/Reset.svelte';
  import FirstUser from './views/FirstUser.svelte';
  import Dashboard from './views/Dashboard.svelte';
  import List from './views/List.svelte';
  import Edit from './views/Edit.svelte';
  import Trash from './views/Trash.svelte';
  import Search from './views/Search.svelte';
  import Account from './views/Account.svelte';
  import MfaSetup from './views/MfaSetup.svelte';
  import MfaVerify from './views/MfaVerify.svelte';
  import Versions from './views/Versions.svelte';
  import Version from './views/Version.svelte';
  import Message from './views/Message.svelte';
  import Icon from './Icon.svelte';

  const themeKey = 'gluon-admin-theme';
  /** @type {import('./context.js').AdminTheme | undefined} */
  let theme = $state();

  /** @type {{ data: any, form: any }} */
  let { data, form } = $props();
  // Before any child renders: every text below reads the interface language. Changing it
  // reloads the page (a plain form post), so the first value is the one that counts.
  setAdminLanguage(untrack(() => data.gluon.lang));

  setAdmin({
    get config() {
      return data.gluon.config;
    },
    get base() {
      return data.gluon.base;
    },
    get user() {
      return data.gluon.user;
    },
    get permissions() {
      return data.gluon.permissions;
    },
    get folders() {
      return data.gluon.folders ?? {};
    },
    get route() {
      return data.gluon.route;
    },
    get theme() {
      return theme;
    },
    setTheme(value) {
      theme = value;
      try {
        localStorage.setItem(themeKey, value);
      } catch {
        console.warn('Gluon CMS could not save the appearance preference.');
      }
    }
  });

  onMount(() => {
    try {
      const saved = localStorage.getItem(themeKey);
      theme = saved === 'light' || saved === 'dark' ? saved : 'system';
    } catch {
      console.warn('Gluon CMS could not read the appearance preference.');
      theme = 'system';
    }
  });

  const publicViews = ['login', 'mfa', 'forgot', 'reset', 'firstUser', 'noAuthCollection'];
  const signedIn = $derived(!publicViews.includes(data.view));
  /** A new key for each document, so the edit form starts fresh when the document changes. */
  const editKey = $derived(`${data.view}:${data.collection ?? data.global ?? ''}:${data.id ?? 'new'}:${data.locale ?? ''}`);
</script>

<svelte:head>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="g-admin" lang={adminLang} dir={adminDir} data-theme={theme} data-ready={theme !== undefined}>
  {#if signedIn}
    <Shell>
      {#if data.view === 'dashboard'}
        <Dashboard {data} {form} />
      {:else if data.view === 'list'}
        {#key `${data.collection}:${JSON.stringify(data.query.filters)}`}
          <List {data} />
        {/key}
      {:else if data.view === 'search'}
        <Search {data} />
      {:else if data.view === 'trash'}
        {#key data.collection}
          <Trash {data} />
        {/key}
      {:else if data.view === 'edit' || data.view === 'global'}
        {#key editKey}
          <Edit {data} />
        {/key}
      {:else if data.view === 'versions'}
        <Versions {data} />
      {:else if data.view === 'version'}
        {#key `${data.version?.id}:${data.locale ?? ''}`}
          <Version {data} />
        {/key}
      {:else if data.view === 'account'}
        <Account {data} {form} />
      {:else if data.view === 'mfaSetup'}
        <MfaSetup {data} {form} />
      {:else if data.view === 'noAccess'}
        <Message title={t('noAccessTitle')} text={t('noAccess')} />
      {:else}
        <Message title={t('notFoundTitle')} text={t('notFound')} />
      {/if}
    </Shell>
  {:else if data.view === 'login'}
    <Login {form} />
  {:else if data.view === 'mfa'}
    <MfaVerify {form} />
  {:else if data.view === 'forgot'}
    <Forgot {form} />
  {:else if data.view === 'reset'}
    <Reset {form} />
  {:else if data.view === 'firstUser'}
    <FirstUser {data} />
  {:else}
    <main class="g-auth" id="gluon-main" tabindex="-1">
      <Message title={t('noAuthTitle')} text={t('noAuth')} />
    </main>
  {/if}

  <div class="g-status" role="status" aria-live="polite">
    {#each status.messages as m (m.id)}
      <div class="g-toast g-toast--{m.tone}">
        <p>{m.text}</p>
        <button type="button" class="g-btn g-btn--small g-icon-btn" aria-label={t('close')} onclick={() => dismiss(m.id)}>
          <Icon name="close" />
        </button>
      </div>
    {/each}
  </div>
</div>
