<script>
  import { onMount } from 'svelte';
  import { formatDate, t, tm } from './i18n.js';
  import { labelForPath } from './form-utils.js';
  import { planned, toLocalInput } from './schedule-utils.js';

  /**
   * What is planned for this document, and the inputs to plan more. Inside the edit form: the
   * buttons submit it (the form reads `plan`), and the inputs are not document fields, so typing
   * in them does not mark the document as changed.
   * @type {{
   *   schedule: any[],
   *   plan: {
   *     open: boolean,
   *     scope: 'one' | 'all',
   *     publish: string | null,
   *     unpublish: string | null,
   *     errors: { publishAt?: string, unpublishAt?: string },
   *     note: string,
   *     problems: string[]
   *   },
   *   fields: any[],
   *   locale: { code: string, label: string } | null,
   *   locales: { code: string, label: string }[],
   *   submitting: boolean
   * }}
   */
  let { schedule, plan = $bindable(), fields, locale, locales, submitting } = $props();

  const multi = $derived(locales.length > 1);
  const codes = $derived(!locale ? [null] : multi && plan.scope === 'all' ? locales.map((l) => l.code) : [locale.code]);
  const langLabel = (/** @type {string | null | undefined} */ code) => locales.find((l) => l.code === code)?.label ?? code ?? '';

  /** By language, as the languages are listed, then by date. */
  const entries = $derived(
    [...schedule].sort(
      (a, b) => locales.findIndex((l) => l.code === a.locale) - locales.findIndex((l) => l.code === b.locale) || String(a.at).localeCompare(String(b.at))
    )
  );
  const willPublish = $derived(schedule.some((e) => e.action === 'publish' && !e.failedAt));

  // The editor's time zone is only known in the browser.
  let mounted = $state(false);
  let zone = $state('');
  onMount(() => {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    mounted = true;
  });

  const inputs = $derived(
    /** @type {const} */ ([
      { action: 'publish', key: 'publishAt', id: 'g-schedule-publish', label: t('publishOn') },
      { action: 'unpublish', key: 'unpublishAt', id: 'g-schedule-unpublish', label: t('unpublishOn') }
    ]).map((input) => {
      const { at, mixed } = planned(schedule, input.action, codes);
      return { ...input, mixed, value: plan[input.action] ?? (mounted ? toLocalInput(at) : '') };
    })
  );
  const mixed = $derived(inputs.some((i) => i.mixed));

  /** @param {any} entry @param {string} kind  'plan' | 'cancel' | 'failed' */
  function lineFor(entry, kind) {
    const publish = entry.action === 'publish';
    const key = {
      plan: publish ? 'planPublish' : 'planUnpublish',
      cancel: publish ? 'cancelPublishing' : 'cancelUnpublishing',
      failed: publish ? 'publishFailed' : 'unpublishFailed'
    }[kind];
    return t(multi ? /** @type {string} */ (key) : `${key}One`, { lang: langLabel(entry.locale), date: formatDate(entry.at, { time: true }) });
  }

  /** @param {{ path?: string, message: string, locale?: string }} e */
  const reason = (e) => `${e.path ? `${labelForPath(fields, e.path)}: ` : ''}${tm(e.message)}`;

  /** Enter here schedules: by itself the form would save a draft. @param {KeyboardEvent & { currentTarget: HTMLElement }} e */
  function onkeydown(e) {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const button = /** @type {HTMLButtonElement | null} */ (e.currentTarget.querySelector('button[value="schedule"]'));
    if (button && !button.disabled) button.form?.requestSubmit(button);
  }
</script>

<div class="g-schedule">
  {#if entries.length}
    <ul class="g-schedule-list" aria-label={t('scheduledList')}>
      {#each entries as entry (`${entry.locale}:${entry.action}`)}
        <li class={entry.failedAt ? 'g-alert g-alert--error' : ''}>
          {#if entry.failedAt}
            <div>
              <p><strong>{lineFor(entry, 'failed')}</strong></p>
              <p class="g-desc">{t('failedAt', { date: formatDate(entry.failedAt, { time: true }) })}</p>
              {#if entry.errors?.length}
                <ul>
                  {#each entry.errors as e, i (i)}<li>{reason(e)}</li>{/each}
                </ul>
              {/if}
            </div>
          {:else}
            <p>{lineFor(entry, 'plan')}</p>
          {/if}
          <button
            type="submit"
            formaction="?/unschedule"
            class="g-btn g-btn--small"
            data-unschedule={entry.action}
            data-locale={entry.locale ?? ''}
            aria-label={lineFor(entry, 'cancel')}
            disabled={submitting}>{t('cancel')}</button
          >
        </li>
      {/each}
    </ul>
    {#if willPublish}<p class="g-desc">{t('latestDraftNote')}</p>{/if}
  {/if}

  <div role="status">
    {#if plan.problems.length}
      <div class="g-alert g-alert--warning">
        <p>{t('cannotPublishYet')}</p>
        <ul>
          {#each plan.problems as text, i (i)}<li>{text}</li>{/each}
        </ul>
      </div>
    {/if}
  </div>

  <details class="g-more" bind:open={plan.open}>
    <summary id="g-schedule-summary">{t('schedule')}</summary>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="g-schedule-body" {onkeydown}>
      {#each inputs as input (input.key)}
        {@const error = plan.errors[input.key]}
        <div class="g-field">
          <label class="g-label" for={input.id}>{input.label}</label>
          <input
            class="g-input"
            id={input.id}
            type="datetime-local"
            dir="ltr"
            value={input.value}
            oninput={(e) => {
              plan[input.action] = e.currentTarget.value;
              delete plan.errors[input.key];
              plan.note = '';
            }}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={[error && `${input.id}-err`, error && plan.note && 'g-schedule-note', 'g-schedule-zone'].filter(Boolean).join(' ')}
          />
          {#if error}<p class="g-error" id="{input.id}-err">{error}</p>{/if}
        </div>
      {/each}
      {#if plan.note}<p id="g-schedule-note">{plan.note}</p>{/if}
      <p class="g-desc" id="g-schedule-zone">{t('timeZoneHint', { zone })}</p>
      {#if multi && locale}
        <fieldset class="g-radios">
          <legend>{t('scheduleLanguages')}</legend>
          <label><input type="radio" name="g-schedule-scope" value="one" bind:group={plan.scope} /> {t('scheduleOnly', { language: locale.label })}</label>
          <label><input type="radio" name="g-schedule-scope" value="all" bind:group={plan.scope} /> {t('scheduleAll')}</label>
        </fieldset>
        <p class="g-desc">{t('sharedNote')}</p>
        {#if mixed}<p class="g-desc">{t('mixedDates')}</p>{/if}
      {/if}
      {#if !willPublish}<p class="g-desc">{t('latestDraftNote')}</p>{/if}
      <button type="submit" name="_intent" value="schedule" class="g-btn g-btn--small" disabled={submitting}>{t('saveAndSchedule')}</button>
    </div>
  </details>
</div>
