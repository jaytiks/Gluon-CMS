<script>
  import { t } from './i18n.js';

  /**
   * A document's publication state in one language: published, published with newer draft
   * changes, or not published. Shown as text, not by colour alone.
   * `lang` is the language's label, `langCode` its code (the label may be in another script).
   * @type {{ status: 'published' | 'changed' | 'draft', lang?: string | null, langCode?: string | null }}
   */
  let { status, lang = null, langCode = null } = $props();
  const text = $derived(status === 'published' ? t('statusPublished') : status === 'changed' ? t('statusChanged') : t('statusDraft'));
</script>

<span class="g-badge g-pub g-pub--{status}">
  {#if lang}<span class="g-pub-lang"><bdi lang={langCode ?? undefined}>{lang}</bdi>:</span>{/if}
  {text}
</span>
