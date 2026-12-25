<script>
  import { t } from './i18n.js';
  import { notify } from './state.svelte.js';

  /**
   * Recovery codes, shown once after they are made. Focus moves here so screen readers announce
   * them; the copy button needs JavaScript (the codes can also be selected and copied by hand).
   * @type {{ codes: string[] }}
   */
  let { codes } = $props();
  /** @type {HTMLElement | undefined} */
  let el = $state();
  $effect(() => {
    el?.focus();
  });

  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      notify(t('copied'));
    } catch {
      notify(t('genericError'), 'error');
    }
  }
</script>

<section class="g-alert g-alert--success g-recovery" tabindex="-1" bind:this={el} aria-labelledby="g-recovery-title">
  <h2 id="g-recovery-title">{t('recoveryCodes')}</h2>
  <p>{t('recoveryCodesIntro')}</p>
  <ol class="g-codes" dir="ltr">
    {#each codes as code (code)}<li><code>{code}</code></li>{/each}
  </ol>
  <div><button type="button" class="g-btn g-btn--small" onclick={copy}>{t('copyCodes')}</button></div>
</section>
