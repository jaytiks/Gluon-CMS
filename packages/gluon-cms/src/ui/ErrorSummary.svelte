<script>
  import { tick } from 'svelte';
  import { labelForPath } from './form-utils.js';
  import { fieldId } from './state.svelte.js';
  import { t } from './i18n.js';

  /**
   * `otherErrors`: problems in other languages (when publishing every language), as text.
   * @type {{ fields: any[], errors: Record<string, string>, message: string | null, otherErrors?: string[], el?: HTMLElement, onreveal: (path: string) => void }}
   */
  let { fields, errors, message, otherErrors = [], el = $bindable(), onreveal } = $props();
  const entries = $derived(Object.entries(errors));

  /** @param {MouseEvent} e @param {string} path */
  async function jump(e, path) {
    e.preventDefault();
    onreveal(path);
    await tick();
    await tick();
    const target = document.getElementById(fieldId(path));
    target?.focus();
    target?.scrollIntoView({ block: 'center' });
  }
</script>

<div class="g-alert g-alert--error" tabindex="-1" bind:this={el} role="alert" aria-labelledby="g-error-summary-title">
  <h2 id="g-error-summary-title">{t('errorSummaryTitle')}</h2>
  {#if message}<p>{message}</p>{/if}
  {#if entries.length}
    <p>{entries.length === 1 ? t('errorSummaryOne') : t('errorSummaryCount', { n: entries.length })}</p>
    <ul>
      {#each entries as [path, text] (path)}
        <li>
          {#if path}
            <a href="#{fieldId(path)}" onclick={(e) => jump(e, path)}><bdi>{labelForPath(fields, path)}</bdi>: {text}</a>
          {:else}
            {text}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if otherErrors.length}
    <p>{t('otherLanguagesErrors')}</p>
    <ul>
      {#each otherErrors as text (text)}<li>{text}</li>{/each}
    </ul>
  {/if}
</div>
