<script>
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { LivePreview } from 'gluon-cms/components';
  import MenuLinks from '#lib/MenuLinks.svelte';
  import { locales } from '#lib/locales.js';
  import { basePath, localePath, texts } from '#lib/site.js';
  import '#lib/site.css';

  let { data, children } = $props();

  const t = $derived(texts(data.locale));
  const others = $derived(locales.filter((l) => l.code !== data.locale));
  const published = $derived(page.error ? [] : page.data.available);
  /** The same page in another language, or that language's front page when it is not published there. */
  const inLanguage = (/** @type {string} */ code) =>
    localePath(code, !published || published.includes(code) ? basePath(page.url.pathname) : '/');

  // On small screens the menu is behind a button.
  let open = $state(false);
  afterNavigate(() => {
    open = false;
  });
</script>

<LivePreview />

<a class="skip" href="#content">{t.skip}</a>
{#if data.preview}<p class="preview" role="note">{t.preview}</p>{/if}

<header>
  <div class="wrap bar">
    <a class="brand" href={localePath(data.locale, '/')}>{data.settings?.siteName}</a>
    <button aria-expanded={open} aria-controls="menu" onclick={() => (open = !open)}>{t.openMenu}</button>
    <div class={['menu', open && 'open']} id="menu">
      <nav aria-label={t.menu}><MenuLinks items={data.navigation?.items} locale={data.locale} /></nav>
      {#if others.length}
        <nav aria-label={t.languages}>
          <ul>
            <!-- A full page load, so the server sets the new language and direction on <html>. -->
            {#each others as { code, label } (code)}
              <li><a href={inLanguage(code)} hreflang={code} lang={code} data-sveltekit-reload>{label}</a></li>
            {/each}
          </ul>
        </nav>
      {/if}
    </div>
  </div>
</header>

<main id="content" tabindex="-1">{@render children()}</main>

<footer>
  <div class="wrap section">
    {#if data.footer?.text}<p>{data.footer.text}</p>{/if}
    <nav aria-label={t.footer}><MenuLinks items={data.footer?.items} locale={data.locale} /></nav>
    <p>© {new Date().getUTCFullYear()} {data.settings?.siteName}</p>
  </div>
</footer>

<style>
  .preview {
    margin: 0;
    padding: 0.4rem 1rem;
    text-align: center;
    background: #ffe9b8;
  }
  header {
    border-block-end: 1px solid var(--line);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 2rem;
    padding-block: 0.75rem;
  }
  .brand {
    margin-inline-end: auto;
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--ink);
    text-decoration: none;
  }
  .menu,
  .menu :global(ul),
  footer :global(ul) {
    display: flex;
    flex-wrap: wrap;
    gap: 0 1.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* The links come from MenuLinks.svelte, so these rules reach into it. */
  header :global(a),
  footer :global(a) {
    display: inline-flex;
    align-items: center;
    min-block-size: 2.75rem;
  }
  .menu :global(a) {
    color: var(--ink);
    text-decoration: none;
  }
  .menu :global(:is(a:hover, a[aria-current])) {
    text-decoration: underline;
    text-underline-offset: 0.4em;
  }
  button {
    display: none;
    min-block-size: 2.75rem;
    padding-inline: 1rem;
    font: inherit;
    color: var(--ink);
    background: none;
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  /* Without scripts the button could not open anything, so the links stay visible. */
  @media (max-width: 48rem) and (scripting: enabled) {
    button {
      display: block;
    }
    .menu {
      flex-basis: 100%;
      flex-direction: column;
      padding-block-start: 0.5rem;
    }
    .menu :global(ul) {
      flex-direction: column;
    }
    .menu:not(.open) {
      display: none;
    }
  }
  footer {
    color: var(--muted);
    border-block-start: 1px solid var(--line);
  }
  footer p {
    margin: 0;
  }
</style>
