<script>
  import { page } from '$app/state';
  import { localeOf, localePath, texts } from './site.js';

  const locale = $derived(localeOf(page.url.pathname));
  const t = $derived(texts(locale));
  const missing = $derived(page.status === 404);
</script>

<svelte:head><title>{missing ? t.notFound : t.problem}</title></svelte:head>

<div class="wrap section">
  <h1>{missing ? t.notFound : t.problem}</h1>
  {#if missing}<p class="lead">{t.notFoundText}</p>{/if}
  <p><a href={localePath(locale, '/')}>{t.home}</a></p>
</div>
