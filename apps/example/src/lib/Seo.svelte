<script>
  import { page } from '$app/state';
  import { basePath, localePath } from './site.js';

  /** @type {{ title: string, description?: string | null, type?: 'website' | 'article', path?: string, image?: any }} `path`: the page's main address, when it has several */
  let { title, description, type = 'website', path, image } = $props();

  const settings = $derived(page.data.settings);
  const locale = $derived(/** @type {'en' | 'ar'} */ (page.data.locale));
  const fullTitle = $derived(settings?.siteName && settings.siteName !== title ? `${title} | ${settings.siteName}` : title);
  const text = $derived(description || settings?.description);
  const base = $derived(path ?? basePath(page.url.pathname));
  /** @param {'en' | 'ar'} to */
  const address = (to) => page.url.origin + localePath(to, base);
  // Search engines are only told about languages in which this page is published.
  const languages = $derived(/** @type {const} */ (['en', 'ar']).filter((l) => page.data.available?.[l] !== false));
</script>

<svelte:head>
  <title>{fullTitle}</title>
  {#if text}<meta name="description" content={text} />{/if}
  <link rel="canonical" href={address(locale)} />
  {#each languages as language (language)}<link rel="alternate" hreflang={language} href={address(language)} />{/each}
  <meta property="og:title" content={fullTitle} />
  {#if text}<meta property="og:description" content={text} />{/if}
  <meta property="og:type" content={type} />
  {#if image?.url}
    <meta property="og:image" content={new URL(image.sizes?.wide?.url ?? image.url, page.url.origin).href} />
    <meta property="og:image:alt" content={image.alt} />
  {/if}
  <meta property="og:url" content={address(locale)} />
</svelte:head>
