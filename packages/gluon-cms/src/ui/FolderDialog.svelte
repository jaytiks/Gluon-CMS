<script>
  import { tick, untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import { goto } from '$app/navigation';
  import { NAME_MAX } from '../uploads/folders.js';
  import { t, tm } from './i18n.js';
  import FolderSelect from './FolderSelect.svelte';
  import Modal from './Modal.svelte';
  import Portal from './Portal.svelte';

  /**
   * Create, rename or move a folder, or move files to one. `folder` is the open folder: the one
   * renamed or moved, or the one a new folder is made in. `ondone` gets the message to show.
   * @type {{ mode: 'create' | 'rename' | 'move' | 'moveFiles', slug: string, folder: import('../uploads/folders.js').Folder | null, ids?: string[], onclose: () => void, ondone: (message: string) => void | Promise<void> }}
   */
  let { mode, slug, folder, ids = [], onclose, ondone } = $props();
  const naming = $derived(mode === 'create' || mode === 'rename');
  const texts = $derived(
    {
      create: { title: t('newFolder'), submit: t('create') },
      rename: { title: t('renameFolder'), submit: t('rename') },
      move: { title: t('moveFolder'), submit: t('move') },
      moveFiles: { title: t('moveFiles'), submit: t('move') }
    }[mode]
  );
  let name = $state(untrack(() => (mode === 'rename' ? (folder?.name ?? '') : '')));
  let place = $state(untrack(() => (mode === 'move' ? folder?.parent : folder?.id) ?? ''));
  let error = $state('');
  let busy = $state(false);
  const uid = $props.id();

  /** @param {any} data  the action's result */
  function message(data) {
    if (mode === 'moveFiles') return data.moved === 1 ? t('filesMovedOne') : t('filesMoved', { n: data.moved });
    const key = { create: 'folderCreated', rename: 'folderRenamed', move: 'folderMoved' }[mode];
    return t(key, { name: data.folder.name });
  }
</script>

<Portal>
  <Modal title={texts.title} {onclose}>
    <form
      class="g-folder-form"
      method="POST"
      action={mode === 'moveFiles' ? '?/moveFiles' : '?/saveFolder'}
      use:enhance={({ cancel }) => {
        if (busy) return cancel();
        busy = true;
        return async ({ result }) => {
          busy = false;
          if (result.type === 'success') return ondone(message(result.data));
          if (result.type === 'redirect') return goto(result.location);
          const data = /** @type {any} */ (result).data;
          error = tm(data?.errors?.[0]?.message ?? data?.message ?? t('genericError'));
          await tick();
          document.getElementById(`g-folder-${uid}`)?.focus();
        };
      }}
    >
      {#if mode === 'moveFiles'}
        {#each ids as id (id)}<input type="hidden" name="id" value={id} />{/each}
      {:else}
        <input type="hidden" name="id" value={mode === 'create' ? '' : folder?.id} />
        {#if mode === 'create'}<input type="hidden" name="parent" value={folder?.id ?? ''} />{/if}
      {/if}
      <div class="g-field">
        <label class="g-label" for="g-folder-{uid}">{naming ? t('name') : t('moveTo')}</label>
        {#if naming}
          <input
            class="g-input"
            id="g-folder-{uid}"
            name="name"
            type="text"
            required
            maxlength={NAME_MAX}
            autocomplete="off"
            dir="auto"
            bind:value={name}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? `g-folder-${uid}-error` : undefined}
          />
        {:else}
          <FolderSelect
            id="g-folder-{uid}"
            name={mode === 'move' ? 'parent' : 'folder'}
            {slug}
            bind:value={place}
            exclude={mode === 'move' && folder ? new Set([folder.id]) : undefined}
            invalid={Boolean(error)}
            describedBy={error ? `g-folder-${uid}-error` : undefined}
          />
        {/if}
        {#if error}<p class="g-error" id="g-folder-{uid}-error">{error}</p>{/if}
      </div>
      <div class="g-actions">
        <button type="submit" class="g-btn g-btn--primary" aria-disabled={busy}>{texts.submit}</button>
        <button type="button" class="g-btn" onclick={onclose}>{t('cancel')}</button>
      </div>
    </form>
  </Modal>
</Portal>
