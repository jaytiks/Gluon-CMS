<script>
  import { formatNumber, texts } from './site.js';

  /** A link to a PDF from the media library, with its size. @type {{ file: any, locale: 'en' | 'ar' }} */
  let { file, locale } = $props();
</script>

{#if file && typeof file === 'object' && file.url}
  <p>
    <a href={file.url} download>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 20h16" /></svg>
      <span>{texts[locale].download} <bdi>(PDF, {formatNumber(locale, Math.max(1, Math.round((file.filesize ?? 0) / 1024)))} KB)</bdi></span>
    </a>
  </p>
{/if}

<style>
  p {
    margin: 0;
  }
  a {
    display: inline-flex;
    gap: 0.5rem;
    align-items: center;
    min-block-size: 2.75rem;
    font-size: 1.125rem;
  }
  svg {
    flex: none;
    inline-size: 1.25rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
</style>
