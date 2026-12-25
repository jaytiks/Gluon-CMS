<script>
  import { page } from '$app/state';
  import { getAdmin } from './context.js';
  import { adminHref } from '../admin/shared/paths.js';
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /**
   * The search box in the panel's header. A plain GET form to the search view, so it works
   * without JavaScript; "/" moves to it from anywhere that is not being typed in.
   */
  const admin = getAdmin();
  const id = $props.id();

  /** The content language being worked in, kept unless it is the default. */
  const locale = $derived.by(() => {
    const code = page.url.searchParams.get('locale');
    const localization = admin.config.localization;
    if (code === localization?.defaultLocale) return null;
    return localization?.locales.find((/** @type {any} */ l) => l.code === code)?.code ?? null;
  });
  // What was searched for on the results page, empty elsewhere; typing overrides it until the URL changes.
  let q = $derived(admin.route.view === 'search' ? (page.url.searchParams.get('q') ?? '') : '');

  /** @type {HTMLInputElement | undefined} */
  let input = $state();

  /** @param {KeyboardEvent} e */
  function shortcut(e) {
    if (e.key !== '/' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const target = /** @type {Element | null} */ (e.target);
    if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]')) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    input?.focus();
    input?.select();
  }
</script>

<svelte:window onkeydown={shortcut} />

<form class="g-global-search" role="search" aria-label={t('globalSearch')} method="GET" action={adminHref(admin.base, 'search')}>
  <label class="g-visually-hidden" for={id}>{t('searchAll')}</label>
  <input class="g-input" {id} type="search" name="q" dir="auto" maxlength="200" placeholder={t('searchAll')} aria-keyshortcuts="/" bind:this={input} bind:value={q} />
  {#if locale}<input type="hidden" name="locale" value={locale} />{/if}
  <button type="submit" class="g-btn g-icon-btn" aria-label={t('searchSubmit')}><Icon name="search" /></button>
</form>
