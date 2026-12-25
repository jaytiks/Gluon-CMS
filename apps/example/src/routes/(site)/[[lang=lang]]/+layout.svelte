<script>
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { LivePreview } from 'gluon-cms/components';
  import '@fontsource-variable/markazi-text';
  import '#lib/site.css';
  import MenuLink from '#lib/MenuLink.svelte';
  import { basePath, localePath, texts } from '#lib/site.js';
  import { refreshSession, session } from '#lib/session.svelte.js';

  let { data, children } = $props();

  const t = $derived(texts[data.locale]);
  const other = $derived(/** @type {'en' | 'ar'} */ (data.locale === 'ar' ? 'en' : 'ar'));
  const base = $derived(basePath(page.url.pathname));
  // The same page in the other language, or that language's home page when it is not published there.
  const otherHref = $derived(localePath(other, page.error || page.data.available?.[other] === false ? '/' : base));
  onMount(refreshSession);
  // On small screens the links are behind a button.
  let open = $state(false);
  afterNavigate(() => {
    open = false;
  });
  const year = new Date().getUTCFullYear();
</script>

<LivePreview />

<a class="skip" href="#content">{t.skip}</a>
{#if data.preview}<p class="notice preview" role="note">{t.preview}</p>{/if}
{#if data.settings?.notice?.show && data.settings.notice.text}<p class="notice">{data.settings.notice.text}</p>{/if}

<header>
  <div class="wrap bar">
    <a class="brand" href={localePath(data.locale, '/')}>
      <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 2c10 0 17 6 18 16s-6 20-18 20S1 30 2 19 10 2 20 2Z" /><path d="M20 9c7 0 11 4 11 10s-4 12-11 12S8 26 9 19s5-10 11-10Z" /><path class="drop" d="M20 13c4 5 5.5 7.5 5.5 10a5.5 5.5 0 0 1-11 0c0-2.5 1.5-5 5.5-10Z" /></svg>
      {data.settings?.siteName}
    </a>
    <a class="search" href={localePath(data.locale, '/search')} aria-label={t.search} aria-current={basePath(page.url.pathname) === '/search' ? 'page' : undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5.5 5.5" /></svg>
    </a>
    <button class="toggle" aria-expanded={open} aria-controls="menu" onclick={() => (open = !open)}>{t.openMenu}</button>
    <div class="links" class:open id="menu">
      <nav aria-label={t.menu}>
        <ul>
          {#each data.navigation?.items ?? [] as item (item.id)}<MenuLink {item} locale={data.locale} />{/each}
        </ul>
      </nav>
      <nav class="account-nav" aria-label={t.account}>
        <a href={localePath(data.locale, '/account')}>{t.favorites}</a>
        {#if session.user}
          <a href={localePath(data.locale, '/account')}>{session.user.name || t.account}</a>
        {:else}
          <a href={localePath(data.locale, '/login')}>{t.login}</a>
        {/if}
      </nav>
      <!-- A full page load, so the server sets the new language and direction on <html>. -->
      <a class="language" href={otherHref} hreflang={other} lang={other} data-sveltekit-reload>{t.otherLanguage}</a>
    </div>
  </div>
</header>

<main id="content" tabindex="-1">{@render children()}</main>

<footer class="contours">
  <div class="wrap foot">
    <p class="motto">{data.footer?.text}</p>
    {#if data.settings?.address}<div><h2>{t.address}</h2><p class="lines">{data.settings.address}</p></div>{/if}
    <div>
      <h2>{t.hours}</h2>
      <p class="lines">{data.settings?.openingHours}</p>
    </div>
    <nav aria-label={t.footer}>
      <ul>
        {#each data.footer?.links ?? [] as item (item.id)}<MenuLink {item} locale={data.locale} />{/each}
        {#if data.settings?.contactEmail}
          <li><a href="mailto:{data.settings.contactEmail}"><bdi>{data.settings.contactEmail}</bdi></a></li>
        {/if}
      </ul>
    </nav>
    <p class="legal">© {year} {data.settings?.siteName}. {data.footer?.legal}</p>
  </div>
</footer>

<style>
  .notice {
    margin: 0;
    padding: 0.4rem 1rem;
    text-align: center;
    color: #fff;
    background: var(--accent);
  }
  .preview {
    color: var(--ink);
    background: #ffe9b8;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 1.25rem;
    padding-block: 0.6rem;
  }
  .brand {
    gap: 0.6rem;
    margin-inline-end: auto;
    font-size: 1.65rem;
    font-weight: 600;
    white-space: nowrap;
    color: var(--ink);
    text-decoration: none;
  }
  .brand svg {
    inline-size: 2.1rem;
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.8;
  }
  .brand .drop {
    fill: var(--accent);
    stroke: none;
  }
  header .search {
    justify-content: center;
    min-inline-size: 2.4rem;
    color: var(--ink);
  }
  .search svg {
    inline-size: 1.4rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .search:hover,
  .search[aria-current] {
    color: var(--accent);
  }
  .links,
  .links ul,
  .account-nav {
    display: flex;
    align-items: center;
    gap: 0 1.4rem;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* Menu links are rendered by MenuLink.svelte, so these reach into it with :global. */
  header a,
  header nav :global(a) {
    display: inline-flex;
    align-items: center;
    min-block-size: 2.4rem;
  }
  .links a,
  .links nav :global(a) {
    font-size: 1.125rem;
    white-space: nowrap;
    color: var(--ink);
    text-decoration-color: transparent;
  }
  .links a:hover,
  .links nav :global(a:hover),
  .links nav :global(a[aria-current]) {
    text-decoration: underline;
    text-decoration-color: var(--accent);
    text-decoration-thickness: 2px;
    text-underline-offset: 0.35em;
  }
  .account-nav {
    padding-inline-start: 1.4rem;
    border-inline-start: 1px solid var(--line);
  }
  .toggle {
    display: none;
    min-block-size: 2.4rem;
    padding-inline: 1rem;
    font: inherit;
    font-weight: 600;
    color: var(--ink);
    background: none;
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
  @media (max-width: 75rem) {
    .links {
      display: grid;
      flex-basis: 100%;
      gap: 0.75rem;
      justify-items: start;
      padding-block: 0.75rem;
    }
    .links ul {
      display: grid;
      justify-items: start;
    }
    .links nav :global(a) {
      font-size: 1.5rem;
    }
    .account-nav {
      padding: 0;
      border: 0;
    }
  }
  /* Without scripts the button could not open anything, so the links stay visible. */
  @media (max-width: 75rem) and (scripting: enabled) {
    .toggle {
      display: block;
    }
    .links:not(.open) {
      display: none;
    }
  }
  @media (max-width: 30rem) {
    .bar {
      gap: 0 0.3rem;
    }
    .brand {
      gap: 0.45rem;
      font-size: 1.4rem;
    }
    .brand svg {
      inline-size: 1.8rem;
    }
    .toggle {
      padding-inline: 0.75rem;
    }
  }
  footer {
    color: #dcebe9;
    background: var(--ink);
  }
  footer :global(a) {
    color: inherit;
  }
  footer nav :global(a) {
    display: inline-flex;
    align-items: center;
    min-block-size: 2rem;
  }
  .foot {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr));
    gap: 2rem;
    padding-block: 3.5rem 2rem;
  }
  .foot p,
  .foot h2 {
    margin: 0;
  }
  .foot h2 {
    margin-block-end: 0.35rem;
    font-size: 1.0625rem;
    font-weight: 600;
    color: #9fc4c4;
  }
  .motto {
    grid-column: 1 / -1;
    max-inline-size: 15em;
    font-size: clamp(1.9rem, 4vw, 2.75rem);
    line-height: 1.05;
    color: #fff;
  }
  :global([lang='ar']) .motto {
    line-height: 1.3;
  }
  .lines {
    white-space: pre-line;
  }
  .legal {
    grid-column: 1 / -1;
    padding-block-start: 1.25rem;
    font-size: 0.9375rem;
    border-block-start: 1px solid rgb(255 255 255 / 22%);
  }
</style>
