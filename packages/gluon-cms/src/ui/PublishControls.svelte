<script>
  import { t } from './i18n.js';
  import StatusBadge from './StatusBadge.svelte';
  import ScheduleControls from './ScheduleControls.svelte';

  /**
   * Save and publish buttons for a collection or global with drafts, inside the edit form.
   * "Save draft" keeps changes private; "Publish" puts the language being edited on the site.
   * Less common actions (publish every language, unpublish) sit behind a disclosure.
   * @type {{
   *   publication: { statuses: Record<string, 'published' | 'changed' | 'draft'> } | null,
   *   locale: { code: string, label: string } | null,
   *   locales: { code: string, label: string }[],
   *   creating: boolean,
   *   submitting: boolean,
   *   dirty: boolean,
   *   autosaveState: 'idle' | 'saving' | 'saved' | 'failed',
   *   autosaveOn: boolean,
   *   schedule?: any[] | null,
   *   plan: any,
   *   fields: any[],
   *   draftButton?: HTMLButtonElement
   * }}
   */
  let { publication, locale, locales, creating, submitting, dirty, autosaveState, autosaveOn, schedule = null, plan = $bindable(), fields, draftButton = $bindable() } =
    $props();

  const multi = $derived(locales.length > 1);
  const statuses = $derived(publication?.statuses ?? {});
  const current = $derived(statuses[locale?.code ?? '*'] ?? 'draft');
  const anyLive = $derived(Object.values(statuses).some((s) => s !== 'draft'));
  const publishLabel = $derived(multi && locale ? t('publishLang', { lang: locale.label }) : t('publish'));
  const autosaveText = $derived(
    autosaveState === 'saving' ? t('autosaving') : autosaveState === 'saved' ? t('autosaved') : autosaveState === 'failed' ? t('autosaveFailed') : ''
  );
</script>

<div class="g-card g-publish">
  <h2 class="g-visually-hidden">{t('publishing')}</h2>
  {#if multi}
    <ul class="g-pub-list" aria-label={t('status')}>
      {#each locales as l (l.code)}
        <li><StatusBadge status={statuses[l.code] ?? 'draft'} lang={l.label} langCode={l.code} /></li>
      {/each}
    </ul>
  {:else}
    <p class="g-pub-list"><StatusBadge status={current} /></p>
  {/if}
  <div class="g-actions">
    <button type="submit" name="_intent" value="draft" class="g-btn" disabled={submitting} bind:this={draftButton}>
      {submitting ? t('saving') : t('saveDraft')}
    </button>
    <button type="submit" name="_intent" value="publish" class="g-btn g-btn--primary" disabled={submitting}>{publishLabel}</button>
    {#if dirty && !autosaveOn}<span class="g-badge">{t('unsaved')}</span>{/if}
  </div>
  {#if autosaveOn}
    <p class="g-desc g-autosave" role="status">{autosaveText}</p>
  {/if}
  {#if !creating && schedule}
    <ScheduleControls {schedule} bind:plan {fields} {locale} {locales} {submitting} />
  {/if}
  {#if !creating && (multi || current !== 'draft')}
    <details class="g-more">
      <summary>{t('morePublishing')}</summary>
      <div class="g-more-body">
        {#if multi}
          <button type="submit" name="_intent" value="publishAll" class="g-btn g-btn--small" disabled={submitting}>{t('publishAll')}</button>
        {/if}
        {#if current !== 'draft'}
          <button type="submit" formaction="?/unpublish" name="_scope" value="one" class="g-btn g-btn--small g-btn--danger" disabled={submitting}>
            {multi && locale ? t('unpublishLang', { lang: locale.label }) : t('unpublish')}
          </button>
        {/if}
        {#if multi && anyLive}
          <button type="submit" formaction="?/unpublish" name="_scope" value="all" class="g-btn g-btn--small g-btn--danger" disabled={submitting}>
            {t('unpublishAll')}
          </button>
        {/if}
      </div>
    </details>
  {/if}
</div>
