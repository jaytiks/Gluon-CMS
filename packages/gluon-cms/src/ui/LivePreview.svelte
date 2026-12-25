<script>
  import { onMount } from 'svelte';
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /**
   * The live preview panel: the real page in a frame beside the form. While it is open the
   * browser carries a preview cookie, so the page shows this editor's drafts; the form
   * autosaves and calls `refresh()`, which asks the page to reload its data (pages that use
   * Gluon's `<LivePreview />` component) or reloads the frame.
   * @type {{ url: string, breakpoints?: { label: string, width: number, height?: number }[] | null, locale?: string | null, onclose: () => void }}
   */
  let { url, breakpoints = null, locale = null, onclose } = $props();
  /** @type {HTMLIFrameElement | undefined} */
  let frame = $state();
  let ready = $state(false);
  let size = $state('responsive');
  /** The page answered: it reloads its own data on request. */
  let listens = false;
  const sizes = $derived([{ label: t('previewResponsive'), width: 0, height: 0 }, ...(breakpoints ?? [])]);
  const current = $derived(sizes.find((s) => (s.width ? `${s.width}` : 'responsive') === size) ?? sizes[0]);

  /** @param {string} name */
  async function post(name) {
    const res = await fetch(`?/${name}`, {
      method: 'POST',
      body: new FormData(),
      headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }
    });
    return res.ok;
  }

  onMount(() => {
    /** @param {MessageEvent} e */
    const onmessage = (e) => {
      if (e.origin !== location.origin || e.source !== frame?.contentWindow) return;
      if (e.data?.type === 'gluon:ready') listens = true;
    };
    window.addEventListener('message', onmessage);
    post('preview').then(() => (ready = true));
    return () => {
      window.removeEventListener('message', onmessage);
      // Leaving the panel ends preview for this browser.
      fetch('?/endPreview', { method: 'POST', body: new FormData(), headers: { 'x-sveltekit-action': 'true' }, keepalive: true });
    };
  });

  /** Show the latest saved draft. */
  export function refresh() {
    if (!frame?.contentWindow) return;
    if (listens) frame.contentWindow.postMessage({ type: 'gluon:refresh' }, location.origin);
    else frame.contentWindow.location.reload();
  }
</script>

<aside class="g-preview" aria-labelledby="g-preview-title">
  <div class="g-preview-bar">
    <div class="g-preview-head">
      <h2 id="g-preview-title" class="g-preview-title">{t('livePreview')}</h2>
      <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" aria-label={t('closePreview')} title={t('closePreview')} onclick={onclose}>
        <Icon name="close" />
      </button>
    </div>
    <div class="g-preview-tools">
      <label class="g-visually-hidden" for="g-preview-size">{t('previewSize')}</label>
      <select id="g-preview-size" class="g-select g-select--small" bind:value={size}>
        {#each sizes as s (s.label)}
          <option value={s.width ? `${s.width}` : 'responsive'}>{s.width ? `${s.label} (${s.width}px)` : s.label}</option>
        {/each}
      </select>
      <a class="g-btn g-btn--small" href={url} target="_blank" rel="noopener">{t('openInNewTab')}</a>
    </div>
  </div>
  <div class="g-preview-stage">
    {#if ready}
      <iframe
        bind:this={frame}
        src={url}
        title={t('previewFrameTitle')}
        lang={locale ?? undefined}
        style:inline-size={current.width ? `${current.width}px` : '100%'}
        style:block-size={current.height ? `${current.height}px` : '100%'}
      ></iframe>
    {:else}
      <p class="g-desc">{t('loading')}</p>
    {/if}
  </div>
</aside>
