<script>
  import { page } from '$app/state';
  import { getAdmin } from './context.js';
  import { labelText } from '../admin/shared/labels.js';
  import { adminHref } from '../admin/shared/paths.js';
  import { t, adminLang } from './i18n.js';
  import Icon from './Icon.svelte';
  import Logo from './Logo.svelte';
  import LanguageSwitch from './LanguageSwitch.svelte';
  import ThemeSelect from './ThemeSelect.svelte';
  import SearchForm from './SearchForm.svelte';

  let { children } = $props();
  const admin = getAdmin();
  let navOpen = $state(false);

  /** Navigation groups: `admin.group` labels, else "Collections" and "Globals". */
  const groups = $derived.by(() => {
    /** @type {Map<string, { label: string, items: { href: string, label: string }[] }>} */
    const map = new Map();
    const add = (/** @type {string} */ label, /** @type {any} */ item) => {
      if (!map.has(label)) map.set(label, { label, items: [] });
      map.get(label)?.items.push(item);
    };
    for (const c of admin.config.collections) {
      if (c.admin.hidden || !admin.permissions?.collections[c.slug]?.read) continue;
      add(labelText(c.admin.group, adminLang, t('collections')), {
        href: adminHref(admin.base, 'collections', c.slug),
        label: labelText(c.labels.plural, adminLang, c.slug)
      });
    }
    for (const g of admin.config.globals) {
      if (g.admin.hidden || !admin.permissions?.globals[g.slug]?.read) continue;
      add(labelText(g.admin.group, adminLang, t('globals')), {
        href: adminHref(admin.base, 'globals', g.slug),
        label: labelText(g.label, adminLang, g.slug)
      });
    }
    return [...map.values()];
  });

  /** The server's rule for the search view: `searchableCollections` in admin/permissions.js. */
  const searchable = $derived(
    admin.config.collections.some((/** @type {any} */ c) => c.search && !c.admin.hidden && admin.permissions?.collections[c.slug]?.read)
  );

  /** @param {string} href */
  const current = (href) => {
    const path = page.url.pathname;
    return path === href || path.startsWith(`${href}/`);
  };

  // Close the menu after navigating on narrow screens.
  $effect(() => {
    void page.url.pathname;
    navOpen = false;
  });
</script>

<a class="g-skip" href="#gluon-main">{t('skipToContent')}</a>
<div class="g-shell">
  <header class="g-header">
    <button
      type="button"
      class="g-btn g-btn--ghost g-menu-toggle"
      aria-expanded={navOpen}
      aria-controls="gluon-nav"
      onclick={() => (navOpen = !navOpen)}
    >
      <Icon name="menu" />
      {t('menu')}
    </button>
    <a class="g-brand" href={admin.base}><Logo /></a>
    {#if searchable}<SearchForm />{/if}
    <div class="g-header-tools">
      <a class="g-btn g-btn--ghost g-account" href={adminHref(admin.base, 'account')} aria-current={current(adminHref(admin.base, 'account')) ? 'page' : undefined}>
        <span class="g-visually-hidden">{t('account')}:</span>
        <bdi>{admin.user?.title || admin.user?.email || t('account')}</bdi>
      </a>
      <ThemeSelect />
      <LanguageSwitch />
      <form method="POST" action="?/logout">
        <button type="submit" class="g-btn g-btn--ghost">{t('signOut')}</button>
      </form>
    </div>
  </header>

  <nav id="gluon-nav" class="g-nav" class:g-nav--open={navOpen} aria-label={t('mainNav')}>
    <ul>
      <li>
        <a href={admin.base} aria-current={page.url.pathname === admin.base ? 'page' : undefined}><Icon name="grid" />{t('dashboard')}</a>
      </li>
    </ul>
    {#each groups as group, i (group.label)}
      <h2 id="g-nav-{i}">{group.label}</h2>
      <ul aria-labelledby="g-nav-{i}">
        {#each group.items as item (item.href)}
          <li><a href={item.href} aria-current={current(item.href) ? 'page' : undefined}>{item.label}</a></li>
        {/each}
      </ul>
    {/each}
  </nav>

  <main id="gluon-main" class="g-main" tabindex="-1">
    {@render children()}
  </main>
</div>
