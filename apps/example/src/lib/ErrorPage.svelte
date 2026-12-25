<script>
  import { page } from '$app/state';
  import { asLocale, localePath, texts } from './site.js';

  const locale = $derived(asLocale(/^\/ar(\/|$)/.test(page.url.pathname) ? 'ar' : 'en'));
  const t = $derived(texts[locale]);
  const missing = $derived(page.status === 404);
</script>

<svelte:head><title>{missing ? t.notFound : t.problem}</title></svelte:head>

<div class="wrap section">
  <h1>{missing ? t.notFound : t.problem}</h1>
  {#if missing}<p class="lead">{t.notFoundText}</p>{/if}
  <p><a href={localePath(locale, '/')}>{t.home}</a></p>
</div>
