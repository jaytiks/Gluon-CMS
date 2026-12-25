<script>
  import { onMount, tick } from 'svelte';
  import { deserialize } from '$app/forms';
  import { goto } from '$app/navigation';
  import { t, tm } from './i18n.js';
  import Modal from './Modal.svelte';
  import Portal from './Portal.svelte';

  /**
   * Confirm deleting a folder with everything in it. The numbers come from the server and are
   * sent back with the confirmation: if they are no longer right, nothing is deleted and the
   * dialog asks again. Cancel has the focus, so nothing is deleted by accident.
   * @type {{ folder: import('../uploads/folders.js').Folder, trash: boolean, onclose: () => void, ondone: (message: string, parent: string | null) => void | Promise<void> }}
   */
  let { folder, trash, onclose, ondone } = $props();
  /** @type {{ folders: number, files: number } | null} */
  let contents = $state(null);
  let changed = $state(false);
  let error = $state('');
  let busy = $state(false);
  /** @type {HTMLButtonElement | undefined} */
  let cancelButton = $state();
  const uid = $props.id();

  /** "2 subfolders and 34 files", without what there is none of. */
  const list = $derived.by(() => {
    if (!contents) return '';
    const { folders, files } = contents;
    const a = folders === 1 ? t('subfolderOne') : t('subfolders', { n: folders });
    const b = files === 1 ? t('fileOne') : t('filesN', { n: files });
    return folders && files ? t('xAndY', { x: a, y: b }) : folders ? a : files ? b : '';
  });
  const confirmLabel = $derived(
    !contents?.files ? t('deleteFolder') : contents.files === 1 ? t('deleteFolderAndFile') : t('deleteFolderAndFiles', { n: contents.files })
  );

  /** Post to an action of the list. @param {string} action @param {Record<string, string>} fields */
  async function post(action, fields) {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    try {
      const res = await fetch(`?/${action}`, { method: 'POST', body, headers: { accept: 'application/json', 'x-sveltekit-action': 'true' } });
      return /** @type {any} */ (deserialize(await res.text()));
    } catch {
      return { type: 'error' };
    }
  }

  onMount(async () => {
    const result = await post('folderContents', { id: folder.id });
    if (result.type === 'success') contents = result.data.contents;
    else if (result.type === 'redirect') await goto(result.location);
    else error = tm(result.data?.message ?? t('genericError'));
  });

  async function confirm() {
    if (busy || !contents) return;
    busy = true;
    const result = await post('deleteFolder', { id: folder.id, folders: String(contents.folders), files: String(contents.files) });
    busy = false;
    if (result.type === 'success') return ondone(t(result.data.trashed ? 'folderDeletedTrash' : 'folderDeleted', { name: folder.name }), result.data.parent);
    if (result.type === 'redirect') return goto(result.location);
    if (result.data?.contents) {
      contents = result.data.contents;
      changed = true;
    } else {
      contents = null;
      error = tm(result.data?.message ?? t('genericError'));
    }
    await tick();
    cancelButton?.focus();
  }
</script>

<Portal>
  <Modal title={t('deleteFolderTitle', { name: folder.name })} {onclose} describedBy="g-folder-delete-{uid}">
    <div class="g-folder-form">
      {#if error}
        <p class="g-alert g-alert--error" role="alert">{error}</p>
      {/if}
      <div id="g-folder-delete-{uid}" role="status">
        {#if contents}
          {#if changed}<p class="g-alert g-alert--error">{t('folderChanged')}</p>{/if}
          {#if list}
            <p>{t('alsoDeletes', { x: list })}{#if contents.files}{' '}{t('pagesLoseFiles')}{/if}</p>
            <p>{t(trash && contents.files ? 'folderToTrash' : 'folderPermanent')}</p>
          {:else}
            <p>{t('folderEmpty')}</p>
          {/if}
        {:else if !error}
          <p>{t('loading')}</p>
        {/if}
      </div>
      <div class="g-actions">
        <button type="button" class="g-btn" data-initial-focus bind:this={cancelButton} onclick={onclose}>{t('cancel')}</button>
        {#if contents}
          <button type="button" class="g-btn g-btn--danger-solid" aria-disabled={busy} onclick={confirm}>{confirmLabel}</button>
        {/if}
      </div>
    </div>
  </Modal>
</Portal>
