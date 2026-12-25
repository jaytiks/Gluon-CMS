<script>
  import { formatDate, t } from './i18n.js';
  import { labelForPath } from './form-utils.js';
  import Modal from './Modal.svelte';
  import Portal from './Portal.svelte';

  /**
   * Somebody else saved while this form was open: what they changed, and whether to keep one's own
   * changes on top of theirs or to drop them. Closing it decides nothing.
   * @type {{
   *   fields: any[],
   *   by: string | null,
   *   updatedAt: string | null,
   *   theirs: string[],
   *   both: string[],
   *   onkeep: () => void,
   *   ondiscard: () => void,
   *   onclose: () => void
   * }}
   */
  let { fields, by, updatedAt, theirs, both, onkeep, ondiscard, onclose } = $props();
  const time = $derived(formatDate(updatedAt, { time: true }));
  const lists = $derived(
    [
      { text: t('conflictTheirs'), paths: theirs },
      { text: t('conflictBoth'), paths: both }
    ].filter((l) => l.paths.length)
  );
</script>

<Portal>
  <Modal title={t('conflictTitle')} {onclose} describedBy="g-conflict-text">
    <p id="g-conflict-text">{by ? t('conflictBy', { name: by, time }) : t('conflictBySomeone', { time })}</p>
    {#each lists as list (list.text)}
      <p>{list.text}</p>
      <ul>
        {#each list.paths as path (path)}<li>{labelForPath(fields, path)}</li>{/each}
      </ul>
    {/each}
    {#snippet footer()}
      <button type="button" class="g-btn g-btn--primary" data-initial-focus onclick={onkeep}>{t('conflictKeep')}</button>
      <button type="button" class="g-btn g-btn--danger" onclick={ondiscard}>{t('conflictDiscard')}</button>
    {/snippet}
  </Modal>
</Portal>
