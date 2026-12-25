<script>
  import { page } from '$app/state';
  import { localeCodes } from './locales.js';
  import { basePath, localePath } from './site.js';

  /** @type {{ title: string, description?: string | null, type?: 'website' | 'article', image?: any }} */
  let { title, description, type = 'website', image } = $props();

  const settings = $derived(page.data.settings);
  const fullTitle = $derived(settings?.siteName && settings.siteName !== title ? `${title} | ${settings.siteName}` : title);
  const text = $derived(description || settings?.description);
  const address = (/** @type {string} */ locale) => page.url.origin + localePath(locale, basePath(page.url.pathname));
  // Search engines are only told about the languages this page is published in.
  const languages = $derived(page.data.available ?? localeCodes);
</script>

<svelte:head>
  <title>{fullTitle}</title>
  {#if text}<meta name="description" content={text} />{/if}
  <link rel="canonical" href={address(page.data.locale)} />
  {#if languages.length > 1}
    {#each languages as language (language)}<link rel="alternate" hreflang={language} href={address(language)} />{/each}
  {/if}
  <meta property="og:title" content={fullTitle} />
  {#if text}<meta property="og:description" content={text} />{/if}
  <meta property="og:type" content={type} />
  <meta property="og:url" content={address(page.data.locale)} />
  {#if image?.url}
    <meta property="og:image" content={new URL(image.sizes?.large?.url ?? image.url, page.url.origin).href} />
    <meta property="og:image:alt" content={image.alt} />
  {/if}
</svelte:head>
